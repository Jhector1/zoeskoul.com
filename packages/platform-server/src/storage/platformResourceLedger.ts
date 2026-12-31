import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import { BUILDER_FREE_STORAGE_BYTES } from "../billing/platformBuilderFreePolicy";
import {publicationOperationKey} from "@zoeskoul/storage-core/publicationIdentity";
export {publicationOperationKey} from "@zoeskoul/storage-core/publicationIdentity";
import { evaluateResourceGrowth, projectResourceCapacity } from "@zoeskoul/storage-core/resourceCapacityPolicy";

type PlatformResourceKey = Prisma.PlatformResourceAccountCreateInput["resource"];

type Tx = Prisma.TransactionClient;
type Scope = Readonly<{ userId: string; resource: PlatformResourceKey }>;
type Operation = Scope & Readonly<{ operationKey: string }>;
const MAX = 9223372036854775807n;
function units(value: bigint, positive = false) {
  if (typeof value !== "bigint" || value < (positive ? 1n : 0n) || value > MAX)
    throw Error("RESOURCE_INVALID_UNITS");
  return value;
}
function operation(input: Operation) {
  if (!input.userId || !input.operationKey || input.operationKey.length > 160 || input.operationKey.trim() !== input.operationKey)
    throw Error("RESOURCE_INVALID_OPERATION");
  return { userId: input.userId, resource: input.resource, operationKey: input.operationKey };
}
function scope(input: Scope) { return { userId: input.userId, resource: input.resource }; }

/** All account mutations (including future grant writers and reconciliation)
 * MUST take this same lock first. Use ReadCommitted transactions, never a
 * stale snapshot established before taking the lock. No remote I/O under lock.
 * Trusted server API only: user identity and metering are not browser inputs. */
export async function lockPlatformResourceAccount(tx: Tx, input: Scope) {
  const key = scope(input);
  const rows = await tx.$queryRaw<Array<{ userId: string }>>`
    SELECT "userId" FROM "PlatformResourceAccount"
    WHERE "userId" = ${key.userId} AND "resource" = ${key.resource}::"PlatformResourceKey"
    FOR UPDATE`;
  if (rows.length !== 1) throw Error("RESOURCE_ACCOUNT_UNAVAILABLE");
  return tx.platformResourceAccount.findUniqueOrThrow({ where: { userId_resource: key } });
}

async function capacityForAccount(tx: Tx, input: Scope, account: { includedUnits: bigint; usedUnits: bigint; meteredAt: Date | null }) {
  if (!account.meteredAt) throw Error("RESOURCE_METERING_UNAVAILABLE");
  const key = scope(input);
  // Capture the time after acquiring the account lock.
  const now = new Date();
  const active = { ...key, revokedAt: null, startsAt: { lte: now },
    OR: [{ endsAt: null }, { endsAt: { gt: now } }] };
  const native = key.resource === MANAGED_BINARY_RESOURCE;
  const grants = await tx.platformResourceGrant.aggregate({ where: native ? {
    ...active, NOT: { sourceKey: { startsWith: BUILDER_STORAGE_PERIOD_PREFIX } },
  } : active, _sum: { units: true } });
  // Subscription capacity is a total allowance, not a purchased add-on.
  // Overlapping paid periods never stack. Independent purchased grants do.
  const plan = native ? await tx.platformResourceGrant.aggregate({ where: {
    ...active, sourceKey: { startsWith: BUILDER_STORAGE_PERIOD_PREFIX },
  }, _max: { units: true } }) : null;
  const planUnits = plan?._max.units ?? 0n;
  const included = planUnits > account.includedUnits ? planUnits : account.includedUnits;
  const pending = await tx.platformResourceReservation.aggregate({ where: {
    ...key, state: "reserved",
  }, _sum: { maximumUnits: true } });
  return { included, used: account.usedUnits,
    purchased: grants._sum.units ?? 0n, reserved: pending._sum.maximumUnits ?? 0n };
}

/** Read-only, repeatable snapshot of the same accounting used at admission.
 * Missing accounts may be projected from the canonical initialization meter;
 * this does not create accounts or authorize growth. */
export async function readPlatformResourceCapacity(client: PrismaClient, input: Scope,
  uninitialized: (tx: Tx) => Promise<{included: bigint; used: bigint}>) {
  return client.$transaction(async tx=>{
    const snapshot=await observePlatformResourceCapacity(tx,input,uninitialized);
    return {...snapshot,capacity:await projectRetainedAdmissionCapacity(tx,input,snapshot.capacity)};
  },{isolationLevel:"RepeatableRead"});
}

async function observePlatformResourceCapacity(tx:Tx,input:Scope,
  uninitialized:(tx:Tx)=>Promise<{included:bigint;used:bigint}>) {
  const account=await tx.platformResourceAccount.findUnique({where:{userId_resource:scope(input)}});
  if(account)return {accountInitialized:true,capacity:projectResourceCapacity(await capacityForAccount(tx,input,account))};
  const observation=await uninitialized(tx);
  return {accountInitialized:false,capacity:projectResourceCapacity({...observation,purchased:0n,reserved:0n})};
}

/** Observed retained storage, NOT additional billable usage. The existing
 * managed-binary ledger already includes some of these bytes. Never add the
 * inventory total to usedUnits or reservedUnits. Ownership is derived from
 * CodeProject, including archived projects whose bytes remain retained.
 * JSON and encrypted drafts measure logical stored representation, not disk
 * allocation, TOAST compression, or a future content-addressed manifest.
 * SQL-maintained per-record byte meters avoid reading payloads on inventory
 * requests. Aggregation still scales with retained metadata row count.
 * Remote bytes are catalog/intents evidence only, not verified R2 existence.
 * The opt-in recorded admission path uses the same metered records; its cost
 * scales with retained metadata and must be reviewed before production rollout. */
const nativeInventoryKeys = [
  "sourceHeads", "sourceRevisions", "agentCheckpoints", "managedManifests",
  "compiledArtifactFiles", "applicationData", "managedBinaryIntents", "galleryAssets", "mediaVariants",
  "distinctRecordedObjects", "remoteImages", "remoteVideos", "remoteOther",
  "sharedObjectKeys", "objectMetadataConflicts",
] as const;
type NativeInventoryKey = typeof nativeInventoryKeys[number];
type NativeInventoryRow = Record<NativeInventoryKey, bigint> & {observedAt:Date};

async function observeNativeRetainedStorage(tx: Tx, userId: string) {
  const [row] = await tx.$queryRaw<NativeInventoryRow[]>`
    WITH owned AS (
      SELECT b.id AS "buildId", c.id AS "codeId", c."retainedPayloadBytes"
      FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
      WHERE c."ownerId"=${userId}
    ), binary_intents AS (
      SELECT i."objectKey", i."byteLength", i.sha256, lower(i."mimeType") AS mime
      FROM "BuildManagedBinaryUploadIntent" i JOIN owned o ON o."buildId"=i."buildProjectId"
      WHERE i."ownerId"=${userId}
    ), gallery AS (
      SELECT a."objectKey", a."byteLength", a.sha256, lower(a."mimeType") AS mime
      FROM "BuildMediaAsset" a JOIN owned o ON o."buildId"=a."buildProjectId"
      WHERE a."ownerId"=${userId}
    ), variants AS (
      SELECT v."objectKey", v."byteLength", v.sha256, lower(v."mimeType") AS mime
      FROM "BuildMediaVariant" v JOIN owned o ON o."buildId"=v."buildProjectId"
      WHERE v."ownerId"=${userId}
    ), objects AS (
      SELECT "objectKey", MAX("byteLength") AS bytes, COUNT(*) AS refs,
        COUNT(DISTINCT "byteLength") AS sizes, COUNT(DISTINCT sha256) AS hashes,
        CASE WHEN bool_and(mime LIKE 'image/%') THEN 'images'
             WHEN bool_and(mime LIKE 'video/%') THEN 'videos' ELSE 'other' END AS category
      FROM (SELECT * FROM binary_intents UNION ALL SELECT * FROM gallery UNION ALL SELECT * FROM variants) r
      GROUP BY "objectKey"
    )
    SELECT transaction_timestamp() AS "observedAt",
      COALESCE((SELECT SUM("retainedPayloadBytes") FROM owned),0)::bigint AS "sourceHeads",
      COALESCE((SELECT SUM(r."retainedPayloadBytes") FROM "CodeProjectRevision" r JOIN owned o ON o."codeId"=r."projectId"),0)::bigint AS "sourceRevisions",
      COALESCE((SELECT SUM(c."retainedPayloadBytes") FROM "ZoeBuildAgentCheckpoint" c JOIN owned o ON o."buildId"=c."buildProjectId" WHERE c."userId"=${userId}),0)::bigint AS "agentCheckpoints",
      COALESCE((SELECT SUM(m."retainedPayloadBytes") FROM "BuildManagedBinaryRevision" m JOIN owned o ON o."buildId"=m."buildProjectId" WHERE m."ownerId"=${userId}),0)::bigint AS "managedManifests",
      COALESCE((SELECT SUM(f."retainedPayloadBytes") FROM "BuildArtifactFile" f JOIN "BuildArtifact" a ON a.id=f."artifactId" JOIN owned o ON o."buildId"=a."buildProjectId"),0)::bigint AS "compiledArtifactFiles",
      -- Independent application databases are not part of the platform inventory.
      0::bigint AS "applicationData",
      COALESCE((SELECT SUM("byteLength") FROM binary_intents),0)::bigint AS "managedBinaryIntents",
      COALESCE((SELECT SUM("byteLength") FROM gallery),0)::bigint AS "galleryAssets",
      COALESCE((SELECT SUM("byteLength") FROM variants),0)::bigint AS "mediaVariants",
      COALESCE((SELECT SUM(bytes) FROM objects),0)::bigint AS "distinctRecordedObjects",
      COALESCE((SELECT SUM(bytes) FROM objects WHERE category='images'),0)::bigint AS "remoteImages",
      COALESCE((SELECT SUM(bytes) FROM objects WHERE category='videos'),0)::bigint AS "remoteVideos",
      COALESCE((SELECT SUM(bytes) FROM objects WHERE category='other'),0)::bigint AS "remoteOther",
      (SELECT COUNT(*) FROM objects WHERE refs>1)::bigint AS "sharedObjectKeys",
      (SELECT COUNT(*) FROM objects WHERE sizes<>1 OR hashes<>1)::bigint AS "objectMetadataConflicts"`;
  if (!row || nativeInventoryKeys.some(k => typeof row[k] !== "bigint" || row[k]<0n))
    throw Error("NATIVE_STORAGE_INVENTORY_INVALID");
  if (row.objectMetadataConflicts !== 0n) throw Error("NATIVE_STORAGE_OBJECT_IDENTITY_CONFLICT");
  const retainedDatabaseBytes = row.sourceHeads + row.sourceRevisions + row.agentCheckpoints +
    row.managedManifests + row.compiledArtifactFiles + row.applicationData;
  if (row.remoteImages + row.remoteVideos + row.remoteOther !== row.distinctRecordedObjects)
    throw Error("NATIVE_STORAGE_CATEGORY_TOTAL_MISMATCH");
  // Each retained database representation and recorded remote object belongs
  // to exactly one category. Conflicting MIME classifications fall into other.
  const categories = {
    source: row.sourceHeads.toString(),
    revisions: row.sourceRevisions.toString(),
    drafts: row.agentCheckpoints.toString(),
    manifests: row.managedManifests.toString(),
    artifacts: row.compiledArtifactFiles.toString(),
    applicationData: row.applicationData.toString(),
    images: row.remoteImages.toString(),
    videos: row.remoteVideos.toString(),
    other: row.remoteOther.toString(),
  };
  return {
    categories,
    observedAt:row.observedAt?.toISOString()??null,
    accounting: "observation_only" as const,
    coverage: "source_revision_checkpoint_manifest_artifact_application_data_catalog" as const,
    retainedDatabaseBytes: retainedDatabaseBytes.toString(),
    recordedRemoteObjectBytes: row.distinctRecordedObjects.toString(),
    observedTotalBytes: (retainedDatabaseBytes + row.distinctRecordedObjects).toString(),
    breakdown: Object.fromEntries(nativeInventoryKeys.map(k=>[k,row[k].toString()])) as Record<NativeInventoryKey,string>,
  };
}

/** One repeatable-read snapshot for existing ledger and observed retained
 * data. No reservation, grant, resource account or storage object is changed.
 * Capacity uses the same reviewed admission floor when enabled; the
 * inventory itself remains an observation, not an additional ledger. */
export async function readNativeRetainedStorageInventory(client: PrismaClient, userId: string) {
  if (!userId) throw Error("RESOURCE_INVALID_OWNER");
  const input = {userId, resource:MANAGED_BINARY_RESOURCE};
  return client.$transaction(async tx => {
    const snapshot=await observePlatformResourceCapacity(tx,input,async t=>({
      included:managedBinaryIncludedBytes(),used:await retainedManagedBinaryBytes(t,userId),
    }));
    const inventory=await observeNativeRetainedStorage(tx,userId);
    return {...snapshot,capacity:await projectRetainedAdmissionCapacity(tx,input,snapshot.capacity,inventory),inventory};
  },{isolationLevel:"RepeatableRead"});
}

/** Metadata and journal reads shared by reconciliation and admission.
 * No object-store requests inside the resource-account transaction. */
async function readRecordedStorageEvidence(tx:Tx,userId:string){
    const input={userId,resource:MANAGED_BINARY_RESOURCE};
    const records = await tx.$queryRaw<Array<{objectKey:string;buildId:string;bytes:bigint;sha256:string;mime:string;kind:string;intentId:string|null;state:string|null}>>`
      WITH owned AS (
        SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
        WHERE c."ownerId"=${userId}
      )
      SELECT i."objectKey", i."buildProjectId" AS "buildId", i."byteLength"::bigint AS bytes,
        i.sha256, lower(i."mimeType") AS mime, 'intent' AS kind, i."assetId" AS "intentId", i.state
        FROM "BuildManagedBinaryUploadIntent" i JOIN owned o ON o.id=i."buildProjectId" WHERE i."ownerId"=${userId}
      UNION ALL
      SELECT a."objectKey", a."buildProjectId", a."byteLength"::bigint, a.sha256, lower(a."mimeType"), 'gallery', NULL, NULL
        FROM "BuildMediaAsset" a JOIN owned o ON o.id=a."buildProjectId" WHERE a."ownerId"=${userId}
      UNION ALL
      SELECT v."objectKey", v."buildProjectId", v."byteLength"::bigint, v.sha256, lower(v."mimeType"), 'variant', NULL, NULL
        FROM "BuildMediaVariant" v JOIN owned o ON o.id=v."buildProjectId" WHERE v."ownerId"=${userId}
      ORDER BY 1,5,6,7`;
    const reservations = await tx.platformResourceReservation.findMany({where: {...input},select:{operationKey:true,state:true,maximumUnits:true,settledUnits:true},orderBy:{operationKey:"asc"}});
    const mediaJobs=await tx.$queryRaw<Array<{id:string;buildId:string;assetId:string;kind:string;state:string}>>`
      SELECT j.id,j."buildProjectId" AS "buildId",j."assetId",j.kind,j.state
      FROM "BuildMediaGenerationJob" j JOIN "BuildProject" b ON b.id=j."buildProjectId"
      JOIN "CodeProject" c ON c.id=b."codeProjectId"
      WHERE j."ownerId"=${userId} AND c."ownerId"=${userId} AND j.funding='credit-metered'
      ORDER BY j.id`;

    const mediaVariants=await tx.$queryRaw<Array<{identity:string;buildId:string;state:string}>>`
      SELECT a.identity,a."buildProjectId" AS "buildId",a.state
      FROM "BuildMediaOptimizationAttempt" a WHERE a."ownerId"=${userId}
      ORDER BY a.identity`;

    return {records,reservations,mediaJobs,mediaVariants};
}

function retainedAdmissionEnabled(input:Scope){
  return input.resource===MANAGED_BINARY_RESOURCE && (process.env.NODE_ENV==="production"||process.env.ZOEBUILD_RETAINED_STORAGE_ADMISSION==="1");
}
// A confirmed empty Runner stays empty until a write is admitted through
// this ledger. Retained workspaces and independent databases can grow between
// samples. Keep the last charge but require another observation for growth.
const measurementLifetime=15*60_000;
export type StorageIssue="missing"|"stale"|"inaccessible"|"inconsistent"|"authentication"|"transport"|"metadata"|"integrity";
export function storageReadIssue(error:unknown):StorageIssue {
  const e=error as {status?:number;code?:string;message?:string}|null;
  if(e?.status===401||e?.status===403)return "authentication";
  if(e?.status===404)return "missing";
  const code=e?.code??e?.message;
  if(code==="BUILD_MEDIA_R2_NETWORK_UNAVAILABLE"||e?.status===429||(e?.status??0)>=500)return "transport";
  if(code==="BUILD_MEDIA_R2_INTEGRITY_FAILURE")return "integrity";
  if(code==="BUILD_MEDIA_R2_HEAD_LENGTH_INVALID"||code==="BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID"||code==="BUILD_MEDIA_R2_READ_TOO_LARGE")return "metadata";
  return code?.startsWith("RESOURCE_")||code==="NATIVE_STORAGE_PUBLISH_SCOPE_INVALID"?"inconsistent":"inaccessible";
}
export function storageDiagnostic(source:"database"|"publication"|"preview"|"upload"|"inventory"|"media"|"reservation",
  category:StorageIssue,observedAt?:Date|null){
  console.warn("RESOURCE_STORAGE_MEASUREMENT_INCOMPLETE",{source,category,
    ageMs:observedAt?Math.max(0,Date.now()-observedAt.getTime()):null,retry:"next-scan"});
}
async function retainedMeasurements(tx:Tx,input:Scope){
  const userId=input.userId;
  const row=await tx.platformResourceAccount.findUnique({where:{userId_resource:scope(input)},
    select:{previewBytes:true,previewPendingBytes:true,previewObservedAt:true,
      applicationDatabaseBytes:true,applicationObservedAt:true}});
  const [resources]=await tx.$queryRaw<Array<{project:boolean;database:Date|null;unresolved:boolean}>>`
    WITH owned AS (
      SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON b."codeProjectId"=c.id
      WHERE c."ownerId"=${userId}
    )
    SELECT EXISTS(SELECT 1 FROM owned) AS project, MAX(r."updatedAt") AS database,
      COALESCE(bool_or(r.status NOT IN ('ready','deleted')),false) AS unresolved
    FROM "BuildResource" r JOIN owned o ON r."buildProjectId"=o.id
    WHERE r.provider='zoebuild-independent-postgres-v1'`;
  if(!resources)throw Error("RESOURCE_STORAGE_INVENTORY_UNAVAILABLE");
  const preview=row?.previewBytes,pending=row?.previewPendingBytes,database=row?.applicationDatabaseBytes;
  const cutoff=Date.now()-measurementLifetime;
  const missing:string[]=[];
  if(resources.project||preview||pending){
    if(preview==null||pending==null||!row?.previewObservedAt||
       ((preview>0n||pending>0n)&&row.previewObservedAt.getTime()<cutoff))missing.push("previews");
  }
  if(resources.database||database){
    if(database==null||!row?.applicationObservedAt||resources.unresolved||(!resources.database&&database>0n)||
       (resources.database&&resources.database>row.applicationObservedAt)||
       row.applicationObservedAt.getTime()<cutoff)missing.push("databases");
  }
  if(missing.includes("previews"))storageDiagnostic("preview",preview==null||pending==null||!row?.previewObservedAt?"missing":"stale",row?.previewObservedAt);
  if(missing.includes("databases"))storageDiagnostic("database",resources.unresolved?"inconsistent":
    database==null||!row?.applicationObservedAt?"missing":"stale",row?.applicationObservedAt);
  // Only a lower bound while missing is nonempty. Never authorize against it.
  return {used:(preview??0n)+(database??0n),reserved:pending??0n,missing,
    preview:{bytes:preview?.toString()??(resources.project?null:"0"),pending:pending?.toString()??(resources.project?null:"0"),observedAt:row?.previewObservedAt?.toISOString()??null},
    database:{bytes:database?.toString()??(resources.database?null:"0"),observedAt:row?.applicationObservedAt?.toISOString()??null}};

}

/** Called before creating a project's first possible preview. Prove absence
 * under the same owner lock. Archived projects are deliberately included. */
export async function initializeFirstPreviewInventory(tx:Tx,userId:string){
  const key={userId,resource:MANAGED_BINARY_RESOURCE};
  if(!retainedAdmissionEnabled(key))return;
  await ensureManagedBinaryResourceAccount(tx,userId);
  const row=await lockPlatformResourceAccount(tx,key);
  if(row.previewObservedAt||row.previewBytes!=null||row.previewPendingBytes!=null)return;
  if(await tx.buildProject.findFirst({where:{codeProject:{ownerId:userId}},select:{id:true}}))return;
  await tx.platformResourceAccount.update({where:{userId_resource:key},
    data:{previewBytes:0n,previewPendingBytes:0n,previewObservedAt:new Date()}});
}

async function retainedAdmissionCapacity(tx:Tx,input:Scope,capacity:{included:bigint;purchased:bigint;used:bigint;reserved:bigint},inventory?:Awaited<ReturnType<typeof observeNativeRetainedStorage>>,observation?:{missing:string[];measurements:Record<string,unknown>}){
  if(!retainedAdmissionEnabled(input))return capacity;
  const measured=await retainedMeasurements(tx,input);
  if(observation){
    observation.missing.push(...measured.missing);
    observation.measurements.previews=measured.preview;
    observation.measurements.databases=measured.database;
  }
  else if(measured.missing.length)throw Error("RESOURCE_STORAGE_MEASUREMENT_REQUIRED");
  const {recordedNativeStorageAdmissionFloor,publishedBundleKeys}=await import("./nativeStorageReconciliation");
  const evidence=await readRecordedStorageEvidence(tx,input.userId);
  // Legacy publications can predate reservations. An unpriced required
  // bundle blocks growth until background reconciliation succeeds.
  const retained=inventory??await observeNativeRetainedStorage(tx,input.userId);
  if(observation)observation.measurements.media={bytes:retained.recordedRemoteObjectBytes,observedAt:retained.observedAt};
  let bundles;
  try{bundles=publishedBundleKeys(input.userId,await publishedBundleRows(tx,input.userId));}
  catch(error){
    if(!observation||!(error instanceof Error&&error.message==="NATIVE_STORAGE_PUBLISH_SCOPE_INVALID"))throw error;
    observation.missing.push("publications");
    bundles=new Map<string,boolean>();
  }
  const publicationRows=evidence.reservations.filter(r=>r.operationKey.startsWith("publication:"));
  const settled=publicationRows.filter(r=>r.state==="settled"&&r.maximumUnits>0n&&r.settledUnits===r.maximumUnits);
  const charged=new Set(settled.map(r=>r.operationKey));
  if(observation){
    const bytes=settled.reduce((sum,row)=>sum+row.settledUnits,0n);
    const last=await tx.platformResourceReservation.aggregate({where:{...input,state:"settled",operationKey:{startsWith:"publication:"}},_max:{finishedAt:true}});
    observation.measurements.publications={bytes:bytes||(!bundles.size&&!observation.missing.includes("publications"))?bytes.toString():null,observedAt:last._max.finishedAt?.toISOString()??null};
  }
  for(const [key,required] of bundles){
    if(required&&!charged.has(publicationOperationKey(key))){
      storageDiagnostic("publication","missing");
      if(!observation)throw Error("RESOURCE_STORAGE_MEASUREMENT_REQUIRED");
      observation.missing.push("publications");
      break;
    }
  }
  const floor=await recordedNativeStorageAdmissionFloor({ownerId:input.userId,snapshot:{...evidence,inventory:retained,capacity:projectResourceCapacity(capacity)}})
    .catch(error=>{storageDiagnostic("media","inconsistent");throw error;});
  // Never reduce existing ledger commitments, even if metadata drift exists.
  return {...capacity,
    used:(floor.used>capacity.used?floor.used:capacity.used)+measured.used,
    reserved:(floor.reserved>capacity.reserved?floor.reserved:capacity.reserved)+measured.reserved};
}
async function projectRetainedAdmissionCapacity(tx:Tx,input:Scope,capacity:ReturnType<typeof projectResourceCapacity>,inventory?:Awaited<ReturnType<typeof observeNativeRetainedStorage>>){
  if(!retainedAdmissionEnabled(input))return capacity;
  const missing:string[]=[],measurements:Record<string,{bytes:string|null;observedAt:string|null;pending?:string|null}>={};
  let projected;
  try{projected=projectResourceCapacity(await retainedAdmissionCapacity(tx,input,{included:BigInt(capacity.included),purchased:BigInt(capacity.purchased),used:BigInt(capacity.used),reserved:BigInt(capacity.reserved)},inventory,{missing,measurements}));}
  catch(error){
    // Display only. Admission always calls retainedAdmissionCapacity directly.
    if(!(error instanceof Error&&error.message.startsWith("NATIVE_STORAGE_")))throw error;
    missing.push(error.message.includes("PUBLISH")?"publications":"media");
    projected=capacity;
  }
  return {...projected,measurements,recovery:missing.length?"pending":"complete",...(missing.length?{unverified:[...new Set(missing)]}:{})};
}

/** Internal reconciliation evidence, never a browser response. Keep object
 * identities private. Remote I/O happens only after this transaction closes. */
export async function readNativeStorageReconciliationSnapshot(client: PrismaClient, userId: string,mediaOnly=false) {
  if (!userId) throw Error("RESOURCE_INVALID_OWNER");
  const input = {userId, resource: MANAGED_BINARY_RESOURCE};
  return client.$transaction(async tx => {
    const account = await observePlatformResourceCapacity(tx,input,async t=>({
      included:managedBinaryIncludedBytes(),used:await retainedManagedBinaryBytes(t,userId),
    }));
    const inventory = await observeNativeRetainedStorage(tx,userId);
    const {records,reservations,mediaJobs,mediaVariants}=await readRecordedStorageEvidence(tx,userId);

    const publishedBundles=mediaOnly?[]:await publishedBundleRows(tx,userId);
    // Thumbnails are not catalogued: probe only the current head and retained
    // revision versions. Absence is normal; deleted-version orphans remain
    // outside the coverage of this read-only inventory.
    const thumbnailVersions = mediaOnly?[]:await tx.$queryRaw<Array<{buildId:string;sourceVersion:number}>>`
      WITH owned AS (
        SELECT b.id, c.id AS "codeId", c."currentVersion"
        FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
        WHERE c."ownerId"=${userId}
      )
      SELECT id AS "buildId", "currentVersion" AS "sourceVersion" FROM owned
      UNION
      SELECT o.id, r.version FROM "CodeProjectRevision" r JOIN owned o ON o."codeId"=r."projectId"
      ORDER BY 1,2`;
    return {...account,inventory,records,reservations,mediaJobs,mediaVariants,publishedBundles,thumbnailVersions};
  },{isolationLevel:"RepeatableRead"});
}

/** A reservation never authorizes a payment or infrastructure allocation.
 * A repeated key reports its prior state; callers must not repeat side effects
 * solely because a reservation is already present. */
export async function reservePlatformResource(client: PrismaClient, input: Operation & { maximumUnits: bigint }) {
  // Validate before opening a transaction, including on invalid requests.
  operation(input);
  units(input.maximumUnits, true);
  return client.$transaction(tx => reservePlatformResourceInTransaction(tx, input), { isolationLevel: "ReadCommitted" });
}

/** Compose the resource reservation and durable operation intent in one
 * ReadCommitted transaction. Acquire the account lock before any artifact
 * locks. Never perform external storage/provider I/O within this transaction.
 * The caller must create an intent only for a new reservation, and throw if
 * that intent cannot be created so the reservation is rolled back as well. */
export async function reservePlatformResourceInTransaction(tx: Tx, input: Operation & { maximumUnits: bigint; admitBeyondCapacity?: boolean }) {
  const key = operation(input);
  const maximumUnits = units(input.maximumUnits, true);
  const account = await lockPlatformResourceAccount(tx, key);
  const prior = await tx.platformResourceReservation.findUnique({ where: { userId_resource_operationKey: key } });
  if (prior) {
    if (prior.maximumUnits !== maximumUnits) throw Error("RESOURCE_OPERATION_CONFLICT");
    return { kind: "existing" as const, state: prior.state };
  }
  // Supporting another owner never transfers or expands storage entitlement.
  if (input.resource===MANAGED_BINARY_RESOURCE || input.admitBeyondCapacity !== true) {
    const capacity = await retainedAdmissionCapacity(tx,key,await capacityForAccount(tx, key, account));
    const decision = evaluateResourceGrowth(capacity, maximumUnits);
    if (decision.capacity.committed + maximumUnits > MAX && decision.allowed) throw Error("RESOURCE_ACCOUNTING_RANGE_EXCEEDED");
    if (!decision.allowed)
      return { kind: "capacity_required" as const, shortfall: decision.shortfall.toString(), capacity: projectResourceCapacity(capacity) };
  }
  // Also invalidate pre-lock serializable source snapshots when only a hold changes.
  if(key.resource===MANAGED_BINARY_RESOURCE)await touchStorageAccount(tx,key.userId);
  await tx.platformResourceReservation.create({ data: { ...key, maximumUnits } });
  return { kind: "reserved" as const, state: "reserved" as const };
}

/** Settle inside the SAME database transaction as the authoritative artifact
 * write when possible. External objects require a durable recovery journal;
 * do not settle or release based on a timeout or an unverified client report. */
export async function finishPlatformResourceInTransaction(tx: Tx, input: Operation & (
  { outcome: "settled"; actualUnits: bigint } | { outcome: "released" }
)) {
  const key = operation(input);
  const actual = input.outcome === "settled" ? units(input.actualUnits) : 0n;
  const account = await lockPlatformResourceAccount(tx, key);
  const prior = await tx.platformResourceReservation.findUniqueOrThrow({ where: { userId_resource_operationKey: key } });
  if (prior.state !== "reserved") {
    if (prior.state !== input.outcome || prior.settledUnits !== actual) throw Error("RESOURCE_SETTLEMENT_CONFLICT");
    return { changed: false };
  }
  if (actual > prior.maximumUnits) throw Error("RESOURCE_SETTLEMENT_EXCEEDS_RESERVATION");
  if (actual > 0n) {
    units(account.usedUnits + actual);
    await tx.platformResourceAccount.update({ where: { userId_resource: scope(key) }, data: { usedUnits: { increment: actual } } });
  }
  await tx.platformResourceReservation.update({ where: { userId_resource_operationKey: key }, data: {
    state: input.outcome, settledUnits: actual, finishedAt: new Date(),
  } });
  return { changed: true };
}

// Existing resource account for managed binary storage. Metered original media
// joins this same ledger; the complete retained-payload quota is not active.
export const MANAGED_BINARY_RESOURCE = "build_managed_binary_bytes" as const;
export function managedBinaryIncludedBytes(env: Readonly<Record<string,string|undefined>> = process.env): bigint {
  const value = env.ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES ?? BUILDER_FREE_STORAGE_BYTES.toString();
  if (!/^(0|[1-9][0-9]{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw Error("MANAGED_BINARY_ALLOWANCE_INVALID");
  return BigInt(value);
}
export async function retainedManagedBinaryBytes(tx:Prisma.TransactionClient,ownerId:string):Promise<bigint> {
  const [row] = await tx.$queryRaw<Array<{bytes:bigint}>>`
    SELECT COALESCE((SELECT SUM("byteLength") FROM "BuildManagedBinaryUploadIntent" WHERE "ownerId"=${ownerId}),0)::bigint AS bytes`;
  if (!row || typeof row.bytes !== "bigint" || row.bytes < 0n) throw Error("MANAGED_BINARY_METER_INVALID");
  return row.bytes;
}

/** Same initialization meter for storage admission and paid-period fulfillment. */
export async function ensureManagedBinaryResourceAccount(tx: Tx, ownerId: string) {
  const scope = {userId:ownerId, resource:MANAGED_BINARY_RESOURCE};
  if (!await tx.platformResourceAccount.findUnique({where:{userId_resource:scope}})) {
    const bytes = await retainedManagedBinaryBytes(tx, ownerId);
    await tx.platformResourceAccount.createMany({data:[{...scope,includedUnits:managedBinaryIncludedBytes(),usedUnits:bytes,meteredAt:new Date()}],skipDuplicates:true});
  }
}

/** Bounded original image/video pilot output. Derivatives, source revisions,
 * thumbnails and publication are separate retained payloads and are NOT covered
 * by this reservation. Never treat this as complete owner quota admission. */
export const METERED_MEDIA_ORIGINAL_MAX_BYTES = 20n * 1024n * 1024n;
export function meteredMediaOriginalOperationKey(jobId:string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(jobId))
    throw Error("MEDIA_STORAGE_JOB_ID_INVALID");
  return `media-original:${jobId}`;
}
function mediaOriginalOperation(input:{ownerId:string;jobId:string}) {
  return {userId:input.ownerId,resource:MANAGED_BINARY_RESOURCE,operationKey:meteredMediaOriginalOperationKey(input.jobId)};
}
/** After acquiring the existing credit wallet lock; in the same transaction
 * as the new credit hold and exclusive job claim. A failed admission must roll
 * back both holds. The existing Serializable media-claim transaction may
 * reject a concurrent snapshot rather than admitting a stale reservation;
 * never retry a provider dispatch on that error. No external provider or R2
 * I/O under database locks. */
export async function reserveMeteredMediaOriginalInTransaction(tx:Tx,input:{ownerId:string;jobId:string;admitBeyondCapacity?:boolean}) {
  const operation=mediaOriginalOperation(input);
  await ensureManagedBinaryResourceAccount(tx,input.ownerId);
  return reservePlatformResourceInTransaction(tx,{...operation,maximumUnits:METERED_MEDIA_ORIGINAL_MAX_BYTES,...(input.admitBeyondCapacity===true?{admitBeyondCapacity:true as const}:{})});
}
/** A replay is never a new dispatch. Require its original resource hold rather
 * than silently creating one after the provider may have charged. */
export async function requireMeteredMediaOriginalHold(tx:Tx,input:{ownerId:string;jobId:string;completed:boolean;actualBytes?:bigint}) {
  const key=mediaOriginalOperation(input);
  const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:key}});
  if(!hold||hold.maximumUnits!==METERED_MEDIA_ORIGINAL_MAX_BYTES ||
    (input.completed ? (hold.state!=="settled" || hold.settledUnits<=0n || hold.settledUnits>hold.maximumUnits ||
      (input.actualBytes!==undefined && hold.settledUnits!==input.actualBytes)) :
      (hold.state!=="reserved" || hold.settledUnits!==0n)))throw Error("MEDIA_STORAGE_HOLD_REQUIRED");
  return hold;
}
/** Settle exact verified imported bytes with the credit settlement and the job
 * transition. Uncertain outcomes leave the maximum held, not released. */
export async function settleMeteredMediaOriginalInTransaction(tx:Tx,input:{ownerId:string;jobId:string;actualBytes:bigint}) {
  if(input.actualBytes<=0n || input.actualBytes>METERED_MEDIA_ORIGINAL_MAX_BYTES)
    throw Error("MEDIA_STORAGE_ACTUAL_BYTES_INVALID");
  const key=mediaOriginalOperation(input);
  await lockPlatformResourceAccount(tx,key);
  await requireMeteredMediaOriginalHold(tx,{...input,completed:false});
  return finishPlatformResourceInTransaction(tx,{...key,outcome:"settled",actualUnits:input.actualBytes});
}

/** Same ledger as original media. Immutable variant identity includes the
 * owner, project, source digest and profile. Hash the long identity only for
 * the reservation key; the attempt retains the full identity. */
export const METERED_MEDIA_VARIANT_MAX_BYTES = 20n * 1024n * 1024n;
export function meteredMediaVariantOperation(input:{ownerId:string;identity:string}) {
  const parts=input.identity.split("/");
  if(parts.length!==6 || parts[0]!=="project-media-variants" || parts[1]!==input.ownerId ||
    !parts.slice(1,4).every(p=>/^[A-Za-z0-9_-]{4,128}$/.test(p)) ||
    !/^[a-f0-9]{64}$/.test(parts[4]!) || !/^[a-z0-9-]{1,64}$/.test(parts[5]!))
    throw Error("MEDIA_VARIANT_STORAGE_IDENTITY_INVALID");
  return {userId:input.ownerId,resource:MANAGED_BINARY_RESOURCE,
    operationKey:`media-variant:${createHash("sha256").update(input.identity).digest("hex")}`};
}
export async function reserveMeteredMediaVariantInTransaction(tx:Tx,input:{ownerId:string;identity:string}) {
  const operation=meteredMediaVariantOperation(input);
  await ensureManagedBinaryResourceAccount(tx,input.ownerId);
  return reservePlatformResourceInTransaction(tx,{...operation,maximumUnits:METERED_MEDIA_VARIANT_MAX_BYTES});
}
export async function settleMeteredMediaVariantInTransaction(tx:Tx,input:{ownerId:string;identity:string;actualBytes:bigint}) {
  if(input.actualBytes<=0n||input.actualBytes>METERED_MEDIA_VARIANT_MAX_BYTES)throw Error("MEDIA_VARIANT_STORAGE_BYTES_INVALID");
  const key=meteredMediaVariantOperation(input);
  await lockPlatformResourceAccount(tx,key);
  const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:key}});
  if(!hold||hold.maximumUnits!==METERED_MEDIA_VARIANT_MAX_BYTES)throw Error("MEDIA_VARIANT_STORAGE_HOLD_REQUIRED");
  return finishPlatformResourceInTransaction(tx,{...key,outcome:"settled",actualUnits:input.actualBytes});
}

const BUILDER_STORAGE_PERIOD_PREFIX = "builder-storage-period:";
function builderStoragePeriodKey(lotId: string) {
  if (!lotId || lotId.length > 128 || !/^[A-Za-z0-9_-]+$/.test(lotId)) throw Error("BUILDER_STORAGE_LOT_INVALID");
  return BUILDER_STORAGE_PERIOD_PREFIX + lotId;
}

/** Internal, after the wallet lock and verified immutable period payment.
 * One storage allowance per credit lot; replay cannot resurrect revoked capacity.
 * Preserve retained files and independent purchased capacity. */
export async function grantBuilderStoragePeriodInTransaction(tx: Tx, input: {
  userId:string; lotId:string; totalBytes:bigint; startsAt:Date; endsAt:Date; created:boolean;
}) {
  const totalBytes = units(input.totalBytes, true);
  if (!Number.isFinite(input.startsAt.getTime()) || !Number.isFinite(input.endsAt.getTime()) || input.endsAt <= input.startsAt)
    throw Error("BUILDER_STORAGE_PERIOD_INVALID");
  const key = { userId:input.userId, resource:MANAGED_BINARY_RESOURCE };
  const sourceKey = builderStoragePeriodKey(input.lotId);
  await ensureManagedBinaryResourceAccount(tx, input.userId);
  const account = await lockPlatformResourceAccount(tx,key);
  if (!account.meteredAt) throw Error("RESOURCE_METERING_UNAVAILABLE");
  if (account.includedUnits > totalBytes) throw Error("BUILDER_STORAGE_BASELINE_EXCEEDS_PLAN");
  if (input.created) await tx.platformResourceGrant.createMany({data:[{...key,sourceKey,units:totalBytes,startsAt:input.startsAt,endsAt:input.endsAt}],skipDuplicates:true});
  const row = await tx.platformResourceGrant.findUnique({where:{sourceKey}});
  if (!row || row.userId !== key.userId || row.resource !== key.resource || row.units !== totalBytes || row.startsAt.getTime() !== input.startsAt.getTime() || row.endsAt?.getTime() !== input.endsAt.getTime())
    throw Error("BUILDER_STORAGE_PERIOD_CONFLICT");
  if (input.created && row.revokedAt) throw Error("BUILDER_STORAGE_PERIOD_REVOKED");
}

/** Called while holding the same wallet lock used by funding. Missing rows
 * are allowed for historical credit-only lots; never create capacity here. */
export async function revokeBuilderStoragePeriodInTransaction(tx: Tx, input:{userId:string;lotId:string;now:Date}) {
  const sourceKey = builderStoragePeriodKey(input.lotId);
  const row = await tx.platformResourceGrant.findUnique({where:{sourceKey}});
  if (!row) return;
  const key = {userId:input.userId,resource:MANAGED_BINARY_RESOURCE};
  if (row.userId !== key.userId || row.resource !== key.resource) throw Error("BUILDER_STORAGE_PERIOD_CONFLICT");
  await lockPlatformResourceAccount(tx,key);
  await tx.platformResourceGrant.updateMany({where:{...key,sourceKey,revokedAt:null},data:{revokedAt:input.now}});
}

export type PreviewStorageMeasurement = Readonly<{bytes:number;pendingBytes:number;observedAt:number}>;

/** The single Runner reports a complete owner snapshot after orphan recovery.
 * Serialize it with every other allocation. A delayed callback cannot release
 * a newer hold. Remote measurement never runs under an account lock. */
export async function reconcileAccountStorage(client:PrismaClient,userId:string,input:{
 preview?:PreviewStorageMeasurement; databaseUnavailable?:boolean; database?:{bytes:bigint;observedAt:Date}; admit?:boolean;
 // A list request can outlive admission or cleanup. Compare its pre-fetch
 // revision under the row lock before accepting even a newer wall clock.
 expectedPreviewAt?:number|null;
}){
 const key={userId,resource:MANAGED_BINARY_RESOURCE};
 if(input.admit&&!input.preview)throw Error("RESOURCE_INVALID_MEASUREMENT");
 return client.$transaction(async tx=>{
   await ensureManagedBinaryResourceAccount(tx,userId);
   const old=await lockPlatformResourceAccount(tx,key);
   if(input.expectedPreviewAt!==undefined&&(old.previewObservedAt?.getTime()??null)!==input.expectedPreviewAt)return false;
   const data:Prisma.PlatformResourceAccountUpdateInput={};
   const p=input.preview;
   if(p){
     if(![p.bytes,p.pendingBytes,p.observedAt].every(v=>Number.isSafeInteger(v)&&v>=0)||!p.observedAt||p.observedAt>Date.now()+60000)
       throw Error("RESOURCE_INVALID_MEASUREMENT");
     if(p.observedAt<Date.now()-measurementLifetime)throw Error("RESOURCE_STALE_MEASUREMENT");
     if(!old.previewObservedAt||p.observedAt>old.previewObservedAt.getTime()){
       data.previewBytes=units(BigInt(p.bytes));data.previewPendingBytes=units(BigInt(p.pendingBytes));
       data.previewObservedAt=new Date(p.observedAt);
     }else if(input.admit)throw Error("RESOURCE_STALE_MEASUREMENT");
     else return false;
   }
   if(input.database){
     const at=input.database.observedAt.getTime();
     if(!Number.isSafeInteger(at)||at>Date.now()+60000||at<Date.now()-measurementLifetime)
       throw Error("RESOURCE_STALE_MEASUREMENT");
   }
   if(input.database&&(!old.applicationObservedAt||input.database.observedAt>old.applicationObservedAt)){
     // A missing allocation journal cannot prove deletion of a previously
     // measured database. An explicit retired journal was verified remotely
     // by readOwnedStandaloneDatabaseUsage before this observation.
     if(input.database.bytes===0n&&old.applicationDatabaseBytes&&old.applicationDatabaseBytes>0n){
       const rows=await tx.buildResource.findMany({where:{provider:"zoebuild-independent-postgres-v1",
         buildProject:{codeProject:{ownerId:userId}}},select:{status:true,updatedAt:true}});
       if(!rows.length||rows.some(r=>r.status!=="deleted"||r.updatedAt>input.database!.observedAt))
         throw Error("RESOURCE_DATABASE_MEASUREMENT_UNAVAILABLE");
     }
     data.applicationDatabaseBytes=units(input.database.bytes);
     data.applicationObservedAt=input.database.observedAt;
   }
   if(Object.keys(data).length)await tx.platformResourceAccount.update({where:{userId_resource:key},data});
   // A verified non-growing transfer (including pending -> retained)
   // cannot spend capacity. Never infer a previous commitment from nulls.
   const covered=p && old.previewBytes!=null && old.previewPendingBytes!=null &&
     old.previewObservedAt && old.previewObservedAt.getTime()>=Date.now()-measurementLifetime &&
     BigInt(p.pendingBytes)<=old.previewPendingBytes &&
     BigInt(p.bytes)+BigInt(p.pendingBytes)<=old.previewBytes+old.previewPendingBytes;
   if(input.admit&&!covered){
     if(input.databaseUnavailable)throw Error("RESOURCE_DATABASE_MEASUREMENT_UNAVAILABLE");
     await requireRetainedStorageCapacity(tx,userId);
   }
   return true;
 },{isolationLevel:"ReadCommitted",timeout:15000});
}

/** For allocations committed within the caller's source transaction. The
 * metering triggers have already calculated the exact new retained bytes. */
export async function requireRetainedStorageCapacity(tx:Tx,userId:string){
 const scope={userId,resource:MANAGED_BINARY_RESOURCE};
 if(!retainedAdmissionEnabled(scope))return;
 await ensureManagedBinaryResourceAccount(tx,userId);
 const account=await lockPlatformResourceAccount(tx,scope);
 await touchStorageAccount(tx,userId);
 const c=await retainedAdmissionCapacity(tx,scope,await capacityForAccount(tx,scope,account));
 if(c.used+c.reserved>c.included+c.purchased)throw Error("RESOURCE_STORAGE_CAPACITY_REQUIRED");
}


function touchStorageAccount(tx:Tx,userId:string){
 return tx.platformResourceAccount.update({where:{userId_resource:{userId,resource:MANAGED_BINARY_RESOURCE}},data:{updatedAt:new Date()}});
}
function publishedBundleRows(tx:Tx,userId:string){
    // Retained release bundle paths and fenced publication targets. The
    // artifact totalBytes describes the compiled files, not the JSON R2 bundle.
    // Measure the exact object before attaching a missing settlement.
    return tx.$queryRaw<Array<{buildId:string;sourceVersion:number;artifactHash:string;objectKey:string;required:boolean}>>`
      WITH owned AS (
        SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
        WHERE c."ownerId"=${userId}
      )
      SELECT a."buildProjectId" AS "buildId", a."sourceVersion", a."artifactHash", a."outputPath" AS "objectKey", true AS required
        FROM "BuildArtifact" a JOIN owned o ON o.id=a."buildProjectId"
        WHERE a.kind='worker-bundle-v1' OR a."outputPath" LIKE 'published-artifacts/%'
      UNION ALL
      SELECT p."buildProjectId", p."targetSourceVersion", p."targetArtifactHash",
        concat('published-artifacts/', ${userId}::text, '/',p."buildProjectId", '/',p."targetSourceVersion", '/',p."targetArtifactHash", '/',p."targetObjectSha256"),
        (p."targetDeploymentId" IS NOT NULL OR (p."completedAt" IS NULL AND p."supersededAt" IS NULL))
        FROM "BuildHostedPublicationOperation" p JOIN owned o ON o.id=p."buildProjectId"
        WHERE p."requestedByOwnerId"=${userId} AND p."targetSourceVersion" IS NOT NULL
          AND p."targetArtifactHash" IS NOT NULL AND p."targetObjectSha256" IS NOT NULL
      ORDER BY 4,5`;
}

function publicationOperation(userId:string,key:string){
 if(!key.startsWith("published-artifacts/"+userId+"/"))throw Error("RESOURCE_INVALID_OPERATION");
 return {userId,resource:MANAGED_BINARY_RESOURCE,operationKey:publicationOperationKey(key)};
}

/** Reserve the actual serialized payload before conditional creation. A failed
 * PUT can have committed. Keep that hold for verified retry or reconciliation. */
export async function reservePublicationStorage(client:PrismaClient,userId:string,key:string,bytes:number){
 const op=publicationOperation(userId,key);
 await client.$transaction(async tx=>{
   await ensureManagedBinaryResourceAccount(tx,userId);
   const result=await reservePlatformResourceInTransaction(tx,{...op,maximumUnits:BigInt(bytes)});
   if(result.kind==="capacity_required")throw Error("RESOURCE_STORAGE_CAPACITY_REQUIRED");
   if(result.state==="released")throw Error("RESOURCE_SETTLEMENT_CONFLICT");
 });
 return ()=>client.$transaction(tx=>finishPlatformResourceInTransaction(tx,{...op,outcome:"settled",actualUnits:BigInt(bytes)}));
}

/** Backfill only owned, already retained objects. No allocation or remote
 * write here. The normal entitlement gate still applies to every new PUT. */
export async function reconcilePublishedStorage(client:PrismaClient,userId:string,stat:(key:string)=>Promise<bigint|null>,
 options:{dryRun?:boolean;issue?:(category:StorageIssue)=>void;measured?:(bytes:bigint)=>void}={}){
 const issue=(category:StorageIssue)=>{storageDiagnostic("publication",category);options.issue?.(category);};
 const {publishedBundleKeys}=await import("./nativeStorageReconciliation");
 const keys=publishedBundleKeys(userId,await publishedBundleRows(client,userId));
 const where={userId,resource:MANAGED_BINARY_RESOURCE,operationKey:{startsWith:"publication:"}};
 const rows=await client.platformResourceReservation.findMany({where,select:{operationKey:true,state:true,maximumUnits:true,settledUnits:true}});
 const known=new Map(rows.map(row=>[row.operationKey,row]));
 const retained=new Set([...keys.keys()].map(publicationOperationKey));
 // A hashed orphan is not proof of deletion. Leave both charges and holds
 // untouched until a scoped deletion journal can prove reclamation.
 for(const row of rows)if(!retained.has(row.operationKey)&&row.state!=="released")issue("inconsistent");
 let complete=true;
 for(const [key,required] of keys){
   const op=publicationOperation(userId,key);
   const recorded=known.get(op.operationKey);
   if(recorded?.state==="settled"&&recorded.settledUnits===recorded.maximumUnits&&recorded.maximumUnits>0n)continue;
   try{
     const bytes=await stat(key);
     if(bytes===null){
       if(required||recorded?.state==="reserved"){complete=false;issue("missing");}
       continue;
     }
     units(bytes,true);
     if(recorded&&(recorded.state!=="reserved"||recorded.maximumUnits!==bytes||recorded.settledUnits!==0n))
       throw Error("RESOURCE_OPERATION_CONFLICT");
     options.measured?.(bytes);
     if(options.dryRun)continue;
     await client.$transaction(async tx=>{
       await ensureManagedBinaryResourceAccount(tx,userId);
       await lockPlatformResourceAccount(tx,op);
       // The external observation can outlive a release or ownership change.
       if(!publishedBundleKeys(userId,await publishedBundleRows(tx,userId)).has(key))throw Error("RESOURCE_OPERATION_CONFLICT");
       const prior=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:op}});
       if(!prior)await tx.platformResourceReservation.create({data:{...op,maximumUnits:bytes}});
       else if(prior.maximumUnits!==bytes||prior.state==="reserved"&&prior.settledUnits!==0n)throw Error("RESOURCE_OPERATION_CONFLICT");
       await finishPlatformResourceInTransaction(tx,{...op,outcome:"settled",actualUnits:bytes});
     });
   }catch(error){
     complete=false;
     issue(storageReadIssue(error));
   }
 }
 const result=await client.platformResourceReservation.aggregate({where:{...where,state:"settled"},_sum:{settledUnits:true}});
 return complete?(result._sum.settledUnits??0n).toString():null;
}
