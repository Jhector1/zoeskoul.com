import "server-only";
import {readOwnedStandaloneDatabaseUsage} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {mergeStandaloneDatabaseInventory} from "../billing/standaloneDatabaseInventory";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import { readNativeStorageReconciliationSnapshot, storageReadIssue, storageDiagnostic,reconcilePublishedStorage, reconcileAccountStorage, type PreviewStorageMeasurement, reservePlatformResourceInTransaction, finishPlatformResourceInTransaction, readPlatformResourceCapacity, readNativeRetainedStorageInventory, MANAGED_BINARY_RESOURCE, managedBinaryIncludedBytes, retainedManagedBinaryBytes, ensureManagedBinaryResourceAccount } from "@zoeskoul/platform-server/billing/platformResourceLedger";

export { MANAGED_BINARY_RESOURCE, managedBinaryIncludedBytes } from "@zoeskoul/platform-server/billing/platformResourceLedger";
export function readManagedBinaryCapacity(client:PrismaClient,ownerId:string) {
  return readPlatformResourceCapacity(client,{userId:ownerId,resource:MANAGED_BINARY_RESOURCE},async tx=>({
    included:managedBinaryIncludedBytes(),used:await retainedManagedBinaryBytes(tx,ownerId),
  }));
}
type RecoveryOptions={dryRun?:boolean;deepAudit?:boolean;report?:(event:string)=>void};
async function refreshSupplementalStorage(client:PrismaClient,ownerId:string,options:RecoveryOptions={}) {
  const observedAt=new Date();
  let issue:Parameters<typeof storageDiagnostic>[1]="inaccessible";
  const usage=await readOwnedStandaloneDatabaseUsage(client,ownerId,undefined,value=>{issue=value;});
  if(usage.state==="unavailable") {
    options.report?.("database-"+issue);
    const last=await client.platformResourceAccount.findUnique({where:{userId_resource:{userId:ownerId,resource:MANAGED_BINARY_RESOURCE}},select:{applicationObservedAt:true}}).catch(()=>null);
    storageDiagnostic("database",issue,last?.applicationObservedAt);
  }else try{
    if(!options.dryRun)await reconcileAccountStorage(client,ownerId,{database:{bytes:BigInt(usage.bytes!),observedAt}});
  }catch(error){options.report?.("database-unconfirmed");storageDiagnostic("database",error instanceof Error&&error.message==="RESOURCE_STALE_MEASUREMENT"?"stale":"inconsistent",observedAt);}
  try{
    const {createZoeBuildPublishInventoryReader}=await import("./cloudflareR2MediaServer");
    let reader:ReturnType<typeof createZoeBuildPublishInventoryReader>|undefined;
    await reconcilePublishedStorage(client,ownerId,key=>(reader??=createZoeBuildPublishInventoryReader(ownerId)).stat(key,true),{
      dryRun:options.dryRun,issue:issue=>options.report?.("publication-"+issue),measured:()=>options.report?.("publication-measured")});
  }catch(error){options.report?.("publication-unconfirmed");storageDiagnostic("publication",storageReadIssue(error));}
}
export async function readNativeStorageInventory(client:PrismaClient,ownerId:string) {
  // Never couple a billing read to an owner-wide remote reconciliation.
  const [snapshot,usage]=await Promise.all([readNativeRetainedStorageInventory(client,ownerId),
    readOwnedStandaloneDatabaseUsage(client,ownerId)]);
  const c=snapshot.capacity;
  const publishedBytes="measurements" in c&&!c.unverified?.includes("publications")
    ?c.measurements.publications?.bytes??null:null;
  return {...snapshot,inventory:{...mergeStandaloneDatabaseInventory(snapshot.inventory,usage),publishedBytes}};
}
export class ManagedBinaryCapacityRequired extends Error {
  constructor(readonly shortfall: string, readonly capacity: Record<string,string>) {
    super("Native file storage capacity reached. Increase capacity or manage retained files before retrying.");
    this.name = "ManagedBinaryCapacityRequired";
  }
}
/** Initialize only absent accounts. Concurrent creators converge through the
 * unique account key. Existing retained intents are conservatively counted,
 * including unresolved pending objects. Do not infer absence from a failed PUT.
 * All subsequent writers must use this resource lock; never reset usage on save. */
export async function reserveManagedBinaryUpload(tx: Prisma.TransactionClient, input: {ownerId:string;assetId:string;byteLength:number}) {
  const scope = {userId:input.ownerId, resource:MANAGED_BINARY_RESOURCE};
  if (!Number.isSafeInteger(input.byteLength) || input.byteLength <= 0) throw Error("MANAGED_BINARY_BYTES_INVALID");
  await ensureManagedBinaryResourceAccount(tx,input.ownerId);
  const result = await reservePlatformResourceInTransaction(tx,{...scope,operationKey:input.assetId,maximumUnits:BigInt(input.byteLength)});
  if (result.kind === "capacity_required") throw new ManagedBinaryCapacityRequired(result.shortfall,result.capacity);
  if (result.kind !== "reserved") throw Error("MANAGED_BINARY_RESERVATION_CONFLICT");
}
export async function settleManagedBinaryUpload(tx:Prisma.TransactionClient,input:{ownerId:string;assetId:string;byteLength:number}) {
  const result=await finishPlatformResourceInTransaction(tx,{userId:input.ownerId,resource:MANAGED_BINARY_RESOURCE,
    operationKey:input.assetId,outcome:"settled",actualUnits:BigInt(input.byteLength)});
  if (!result.changed) throw Error("MANAGED_BINARY_SETTLEMENT_CONFLICT");
}

/** Private service dispatch only. Reuse the saved-source owner fence, never
 * accept a user ID, project title, object path or browser measurement. */
export async function recordPreviewStorage(value:unknown){
 if(!value||typeof value!=="object")return false;
 const row=value as Record<string,unknown>;
 if(typeof row.admit!=="boolean")return false;
 const {resolveSavedPreviewOwner}=await import("./reactPreviewSourceAttestationServer");
 const owner=await resolveSavedPreviewOwner({actorKey:row.actorKey,request:row});
 if(!owner)return false;
 const {prisma}=await import("@zoeskoul/platform-server/prisma");
 const userId=owner.access.userId;
 const observedAt=new Date();
 const usage=row.admit?await readOwnedStandaloneDatabaseUsage(prisma,userId,undefined,issue=>storageDiagnostic("database",issue)):null;
 return reconcileAccountStorage(prisma,userId,{preview:row as PreviewStorageMeasurement,admit:row.admit,databaseUnavailable:usage?.state==="unavailable",
   ...(usage&&usage.state!=="unavailable"?{database:{bytes:BigInt(usage.bytes!),observedAt}}:{})});
}

/** The existing generation worker revisits measured resources even when the
 * editor is closed. A failed owner cannot starve the rest of the scan. Only
 * the reconciled Runner may certify that an orphan workspace has gone. */
export async function advanceStorageMeasurements(client:PrismaClient,cursor:string,options:RecoveryOptions={}){
 const owners=await client.$queryRaw<Array<{owner:string;preview:boolean;supplemental:boolean}>>`
   WITH candidates AS (
     -- Bootstrap pre-migration owners, including archived projects and owners
     -- without a ledger row. Newly created first projects initialize in-transaction.
     SELECT c."ownerId" AS owner,true AS preview,false AS supplemental
     FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
     LEFT JOIN "PlatformResourceAccount" a ON a."userId"=c."ownerId" AND a.resource='build_managed_binary_bytes'
     WHERE a."previewObservedAt" IS NULL OR a."previewBytes" IS NULL OR a."previewPendingBytes" IS NULL
     UNION ALL
     SELECT "userId" AS owner,true AS preview,false AS supplemental
     FROM "PlatformResourceAccount" WHERE resource='build_managed_binary_bytes'
       AND ("previewBytes">0 OR "previewPendingBytes">0)
     UNION ALL
     SELECT "ownerId",false,true FROM "BuildManagedBinaryUploadIntent"
       WHERE state='pending' AND "updatedAt"<now()-interval '15 minutes'
     UNION ALL
     SELECT "userId",false,true FROM "PlatformResourceAccount"
       WHERE resource='build_managed_binary_bytes' AND "applicationDatabaseBytes">0
     UNION ALL
     SELECT c."ownerId",false,true FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
     WHERE EXISTS (SELECT 1 FROM "BuildResource" r WHERE r."buildProjectId"=b.id AND r.provider='zoebuild-independent-postgres-v1')
        OR EXISTS (SELECT 1 FROM "BuildArtifact" a WHERE a."buildProjectId"=b.id AND (a.kind='worker-bundle-v1' OR a."outputPath" LIKE 'published-artifacts/%'))
        OR EXISTS (SELECT 1 FROM "BuildHostedPublicationOperation" p WHERE p."buildProjectId"=b.id AND p."targetObjectSha256" IS NOT NULL)
     UNION ALL
     SELECT "userId",false,true FROM "PlatformResourceAccount"
       WHERE resource='build_managed_binary_bytes' AND "usedUnits">0
     UNION ALL
     SELECT "ownerId",false,true FROM "BuildMediaVariant"
     UNION ALL
     SELECT "ownerId",false,true FROM "BuildMediaAsset"
     UNION ALL
     SELECT "ownerId",false,true FROM "BuildManagedBinaryUploadIntent"
     UNION ALL
     SELECT "userId",false,true FROM "PlatformResourceReservation" WHERE resource='build_managed_binary_bytes'
   )
   SELECT owner,bool_or(preview) AS preview,bool_or(supplemental) AS supplemental FROM candidates
   WHERE owner COLLATE "C">${cursor} GROUP BY owner ORDER BY owner COLLATE "C" LIMIT 4`;
 for(const {owner,preview,supplemental} of owners){
   options.report?.("owners");
   if(preview)try{
     const {controlOwnedPreviews}=await import("./controlOwnedPreviews");
     const result=await controlOwnedPreviews(owner,{action:"list"},options.dryRun);
     if(!result||!("storageMeasured" in result)||!result.storageMeasured){options.report?.("preview-inconsistent");storageDiagnostic("preview","inconsistent");}
   }catch{options.report?.("preview-inaccessible");storageDiagnostic("preview","inaccessible");}
   if(supplemental)try{
     await refreshSupplementalStorage(client,owner,options);
   }catch{options.report?.("inventory-inaccessible");storageDiagnostic("inventory","inaccessible");}
   if(supplemental&&options.deepAudit!==false)try{
     // Reuse the canonical owner/object/hold matcher, including legacy
     // objects and unresolved reservations. Never free ambiguous bytes.
     const snapshot=await readNativeStorageReconciliationSnapshot(client,owner,true);
     const {inspectNativeStorageReconciliation}=await import("@zoeskoul/platform-server/billing/nativeStorageReconciliation");
     const {createZoeBuildMediaInventoryReader}=await import("./cloudflareR2MediaServer");
     let reader:ReturnType<typeof createZoeBuildMediaInventoryReader>|undefined;
     const recoverable:typeof snapshot.records=[];
     const audit=await inspectNativeStorageReconciliation({ownerId:owner,snapshot,
       stat:(key,verifyDigest)=>(reader??=createZoeBuildMediaInventoryReader(owner)).stat(key,verifyDigest),
       verifiedIntent:async row=>{recoverable.push(row);}});
     // Finish inspecting the complete snapshot before opening a writer.
     for(const row of recoverable)try{
       const {recoverRecordedIntent}=await import("./managedBinaryUploadJournal");
       const outcome=await recoverRecordedIntent(client,owner,row,options.dryRun);
       options.report?.("intent-"+outcome);
     }catch{options.report?.("intent-unconfirmed");storageDiagnostic("upload","inconsistent");}
     for(const code of Object.keys(audit.issues)){
       options.report?.(code);
       storageDiagnostic("media",code==="RETAINED_OBJECT_MISSING"?"missing":code==="REMOTE_METADATA_UNAVAILABLE"?"inaccessible":"inconsistent");
     }
   }catch(error){options.report?.("media-unconfirmed");storageDiagnostic("media",storageReadIssue(error));}
   if(supplemental)try{
     const {reconcilePendingUpload}=await import("./managedBinaryUploadJournal");
     const {readManagedBinaryR2Object}=await import("./managedBinaryR2Read");
     const issue=await reconcilePendingUpload(client,owner,readManagedBinaryR2Object,options.dryRun);
     if(issue){options.report?.("upload-"+issue);storageDiagnostic("upload",issue);}
   }catch{options.report?.("reservation-inaccessible");storageDiagnostic("reservation","inaccessible");}
 }
 return owners.length===4?owners[3]!.owner:"";
}

/** Authenticated candidate readiness. No owner data leaves this service. */
export async function verifyStorageMeasurementSchema(){
 const {prisma}=await import("@zoeskoul/platform-server/prisma");
 await prisma.platformResourceAccount.findFirst({select:{previewBytes:true,previewPendingBytes:true,
   previewObservedAt:true,applicationDatabaseBytes:true,applicationObservedAt:true}});
}
