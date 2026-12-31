import {buildMediaObjectKey} from "@zoeskoul/storage-core/keys";
import "server-only";
import {isNativeAvMime,isWebsitePassiveAssetMime} from "@zoeskoul/build-executor-contracts";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
/**
 * AI4B4E2C: private R2 ingress that writes a durable, owner-scoped upload
 * intent BEFORE issuing PUT. This is not a browser route or public gallery.
 * The existing staging bridge invokes upload() and, after it returns, journal().
 * Uncommitted intents remain private. Stale-upload reclamation is handled by
 * managedBinaryReclamation; ambiguous pending PUTs remain charged until a
 * reconciliation path can verify the remote object's existence or absence.
 */
import {Prisma,type PrismaClient} from "@zoeskoul/db";
import {initialWorkspaceOperationId,initialWorkspaceWhere} from "./initialWorkspaceAuthority";
import {generalManagedProjectEligible} from "./managedBinaryPrismaPolicy";
import {reserveManagedBinaryUpload,settleManagedBinaryUpload} from "./managedBinaryResource";
import {
  assertBuildMediaImageSignature,
  type BuildMediaPrivateObjectStore,
} from "@zoeskoul/build-application";
import {
  ManagedBinaryRevisionError,
  validateManagedBinaryPath,
  validateServerVerifiedBinaryAsset,
  type ManagedBinaryScope,
  type ServerVerifiedBinaryAsset,
} from "./managedBinaryRevision";
import type {PrivateStagingUpload} from "./managedBinaryStaging";
import {isManagedNativeRasterMime} from "./managedNativeRasterPolicy";

const MAX_BYTES = ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
function fail(code: string): never { throw new ManagedBinaryRevisionError(code); }

async function sha256(bytes: Uint8Array): Promise<string> {
  const copy = Uint8Array.from(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}

export function createDurableManagedBinaryUploader(input: Readonly<{
  scope: ManagedBinaryScope;
  general?: boolean;
  /** Trusted verified-promotion caller only; not a browser option. */
  initialPromotion?: boolean;
  baseVersion: number;
  client: PrismaClient;
  store: BuildMediaPrivateObjectStore;
  /** Authorized administrator support admission may exceed the customer plan allowance. */
  /** Real binary decoders from trusted server callers, never browser options. */
  inspectPng: (bytes: Uint8Array) => Promise<Readonly<{mimeType: string}>>;
  inspectPassiveAsset?: (bytes:Uint8Array,mimeType:string)=>Promise<Readonly<{mimeType:string}>>;
  inspectAv?: (bytes: Uint8Array, mimeType: string) => Promise<Readonly<{mimeType: string}>>;
  inspectRaster?: (bytes: Uint8Array, mimeType: string) => Promise<Readonly<{mimeType: string}>>;
}>): Readonly<{
  upload: PrivateStagingUpload;
  journal: (asset: ServerVerifiedBinaryAsset) => Promise<void>;
}> {
  const {scope, baseVersion, client, store} = input;
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 0 || (baseVersion===0) !== (input.initialPromotion===true)) fail("MANAGED_UPLOAD_VERSION_INVALID");
  async function requireOwner(tx:Prisma.TransactionClient): Promise<void> {
    if(baseVersion===0){
      const row=await tx.codeProject.findFirst({where:initialWorkspaceWhere(scope),select:{creationRequestKey:true}});
      if(!row||!initialWorkspaceOperationId(row.creationRequestKey))return fail("MANAGED_UPLOAD_OWNER_OR_VERSION_INVALID");
      return;
    }
    const project = await tx.buildProject.findFirst({
      where: {id: scope.buildProjectId, status: {not: "archived"},
        codeProject: {ownerId: scope.ownerId, archivedAt: null}},
      select: {stackId:true,codeProject: {select: {currentVersion: true,visibility:true,shareToken:true}}},
    });
    if (!project || project.codeProject.currentVersion !== baseVersion || (input.general && !generalManagedProjectEligible(project))) {
      return fail("MANAGED_UPLOAD_OWNER_OR_VERSION_INVALID");
    }
  }
  const upload: PrivateStagingUpload = async request => {
    // Non-PNG ingress requires the explicit trusted scoped raster decoder.
    const raster = isManagedNativeRasterMime(request.mimeType) && input.inspectRaster;
    const av=isNativeAvMime(request.mimeType)&&input.inspectAv;
    const passive=isWebsitePassiveAssetMime(request.mimeType)&&input.inspectPassiveAsset;
    if ((request.mimeType !== "image/png" && !raster && !av && !passive) || !(request.bytes instanceof Uint8Array) ||
        !request.bytes.byteLength || request.bytes.byteLength > MAX_BYTES) {
      return fail("MANAGED_UPLOAD_UNSUPPORTED_OR_OVERSIZE");
    }
    validateManagedBinaryPath(request.path, request.mimeType);
    const bytes = Uint8Array.from(request.bytes);
    if(!av&&!passive)assertBuildMediaImageSignature(bytes, request.mimeType);
    const inspected = passive ? await passive(bytes,request.mimeType) : av ? await av(bytes,request.mimeType) : raster ? await raster(bytes,request.mimeType) : await input.inspectPng(bytes);
    if (inspected.mimeType !== request.mimeType) return fail("MANAGED_UPLOAD_DECODE_MISMATCH");
    const sha = await sha256(bytes);
    const assetId = `asset_${crypto.randomUUID().replaceAll("-", "")}`;
    const objectKey = buildMediaObjectKey({ownerId:scope.ownerId,buildProjectId:scope.buildProjectId},assetId,sha);
    const verified = validateServerVerifiedBinaryAsset({
      ...scope, assetId, objectKey, sha256: sha,
      mimeType: request.mimeType, byteLength: bytes.length,
    }, scope);
    // This INSERT commits independently BEFORE any R2 call. A crash or failed
    // PUT leaves a private PENDING journal entry, never a ready gallery asset.
    await client.$transaction(async tx => {
      await requireOwner(tx);
      // The account reservation and intent commit together before remote I/O.
      await reserveManagedBinaryUpload(tx,{ownerId:scope.ownerId,assetId,byteLength:bytes.length});
      await requireOwner(tx);
      await tx.buildManagedBinaryUploadIntent.create({data: {
        assetId, buildProjectId: scope.buildProjectId, ownerId: scope.ownerId,
        plannedBaseVersion: baseVersion, objectKey,
        sha256: sha, mimeType: request.mimeType, byteLength: bytes.length,
        state: "pending",
      }});
    },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
    const stored = await store.putIfAbsent({
      key: objectKey, bytes, mimeType: request.mimeType, sha256: sha,
    });
    if (stored !== "created" && stored !== "already-exists") {
      return fail("MANAGED_UPLOAD_R2_INVALID_RESULT");
    }
    if (stored === "already-exists") {
      const existing = await store.read(objectKey);
      if (!(existing instanceof Uint8Array) || existing.length !== bytes.length ||
          await sha256(existing) !== sha) return fail("MANAGED_UPLOAD_R2_COLLISION");
    }
    // The verified PUT and journal state are settled together. An ambiguous
    // failure leaves the original durable reservation held for reconciliation.
    await confirmManagedUpload(client,verified);
    return verified;
  };
  return {
    upload,
    journal: async asset => {
      const verified = validateServerVerifiedBinaryAsset(asset, scope);
      const row = await client.buildManagedBinaryUploadIntent.findFirst({
        where: {assetId: verified.assetId, buildProjectId: scope.buildProjectId,
          ownerId: scope.ownerId, state: "uploaded"},
      });
      if (!row || row.plannedBaseVersion !== baseVersion ||
          row.objectKey !== verified.objectKey || row.sha256 !== verified.sha256 ||
          row.mimeType !== verified.mimeType || row.byteLength !== verified.byteLength) {
        fail("MANAGED_UPLOAD_JOURNAL_UNVERIFIED");
      }
    },
  };
}

/** Shared by synchronous PUT and readback after a lost acknowledgement.
 * Exact immutable metadata, state and account settlement change together. */
async function confirmManagedUpload(client:PrismaClient,asset:ServerVerifiedBinaryAsset){
  const {ownerId,buildProjectId,assetId,byteLength,sha256,objectKey,mimeType}=asset;
  await client.$transaction(async tx=>{
    await settleManagedBinaryUpload(tx,{ownerId,assetId,byteLength});
    const updated=await tx.buildManagedBinaryUploadIntent.updateMany({
      where:{assetId,ownerId,buildProjectId,objectKey,sha256,mimeType,byteLength,state:"pending",
        buildProject:{codeProject:{ownerId}}},data:{state:"uploaded"}});
    if(updated.count!==1)fail("MANAGED_UPLOAD_JOURNAL_CONFLICT");
  },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
}

export async function reconcilePendingUpload(client:PrismaClient,ownerId:string,read:BuildMediaPrivateObjectStore["read"],dryRun=false){
  const intent=await client.buildManagedBinaryUploadIntent.findFirst({
    where:{ownerId,state:"pending",updatedAt:{lt:new Date(Date.now()-15*60_000)},buildProject:{codeProject:{ownerId}}},
    orderBy:[{updatedAt:"asc"},{assetId:"asc"}]});
  if(!intent)return;
  // Rotate even an unreachable object, without releasing its reservation.
  const claim=dryRun?{count:1}:await client.buildManagedBinaryUploadIntent.updateMany({where:{assetId:intent.assetId,ownerId,
    state:"pending",updatedAt:intent.updatedAt},data:{updatedAt:new Date()}});
  if(!claim.count)return;
  const verified=validateServerVerifiedBinaryAsset(intent,{ownerId,buildProjectId:intent.buildProjectId});
  const bytes=await read(verified.objectKey);
  if(!bytes)return "missing";
  if(bytes.length!==verified.byteLength||await sha256(bytes)!==verified.sha256)return "inconsistent";
  await recoverRecordedIntent(client,ownerId,{kind:"intent",state:"pending",intentId:verified.assetId,
    bytes:BigInt(verified.byteLength),mime:verified.mimeType,sha256:verified.sha256,objectKey:verified.objectKey,
    buildId:verified.buildProjectId},dryRun);
}

/** A legacy intent already contributes to both the
 * bootstrap meter and the retained admission floor. Attach the missing receipt
 * without incrementing that meter twice. Never adopt a conflicting hold. */
export async function recoverRecordedIntent(client:PrismaClient,ownerId:string,
  row:import("@zoeskoul/platform-server/billing/nativeStorageReconciliation").RecordedIntent,dryRun=false){
 const {ensureManagedBinaryResourceAccount,lockPlatformResourceAccount,MANAGED_BINARY_RESOURCE}=await import("@zoeskoul/platform-server/billing/platformResourceLedger");
 if(!row.intentId||row.kind!=="intent"||(row.state!=="pending"&&row.state!=="uploaded"&&row.state!=="committed"))return fail("MANAGED_UPLOAD_JOURNAL_CONFLICT");
 const state=row.state;
 const scope={ownerId,buildProjectId:row.buildId};
 const asset=validateServerVerifiedBinaryAsset({...scope,assetId:row.intentId,objectKey:row.objectKey,sha256:row.sha256,
   mimeType:row.mime,byteLength:Number(row.bytes)},scope);
 if(dryRun)return "recoverable";
 return client.$transaction(async tx=>{
   const key={userId:ownerId,resource:MANAGED_BINARY_RESOURCE,operationKey:asset.assetId};
   await ensureManagedBinaryResourceAccount(tx,ownerId);
   await lockPlatformResourceAccount(tx,key);
   const current=await tx.buildManagedBinaryUploadIntent.findFirst({where:{...asset,state,
     buildProject:{codeProject:{ownerId}}},select:{assetId:true}});
   if(!current)return fail("MANAGED_UPLOAD_JOURNAL_CONFLICT");
   const prior=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:key}});
   if(!prior){
     await tx.platformResourceReservation.create({data:{...key,state:"settled",maximumUnits:row.bytes,settledUnits:row.bytes,finishedAt:new Date()}});
   }else{
     if(prior.maximumUnits!==row.bytes)return fail("MANAGED_UPLOAD_JOURNAL_CONFLICT");
     if(prior.state==="reserved"&&prior.settledUnits===0n){
       await settleManagedBinaryUpload(tx,{ownerId,assetId:asset.assetId,byteLength:asset.byteLength});
     }else if(prior.state!=="settled"||prior.settledUnits!==row.bytes)return fail("MANAGED_UPLOAD_JOURNAL_CONFLICT");
   }
   if(state==="pending"){
     const changed=await tx.buildManagedBinaryUploadIntent.updateMany({where:{...asset,state,
       buildProject:{codeProject:{ownerId}}},data:{state:"uploaded"}});
     if(changed.count!==1)return fail("MANAGED_UPLOAD_JOURNAL_CONFLICT");
   }
   return "recovered";
 },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
}
