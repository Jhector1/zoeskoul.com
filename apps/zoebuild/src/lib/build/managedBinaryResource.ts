import "server-only";
import {readOwnedStandaloneDatabaseUsage} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {mergeStandaloneDatabaseInventory} from "../billing/standaloneDatabaseInventory";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import { storageDiagnostic,reconcilePublishedStorage, reconcileAccountStorage, type PreviewStorageMeasurement, reservePlatformResourceInTransaction, finishPlatformResourceInTransaction, readPlatformResourceCapacity, readNativeRetainedStorageInventory, MANAGED_BINARY_RESOURCE, managedBinaryIncludedBytes, retainedManagedBinaryBytes, ensureManagedBinaryResourceAccount } from "@zoeskoul/platform-server/billing/platformResourceLedger";

export { MANAGED_BINARY_RESOURCE, managedBinaryIncludedBytes } from "@zoeskoul/platform-server/billing/platformResourceLedger";
export function readManagedBinaryCapacity(client:PrismaClient,ownerId:string) {
  return readPlatformResourceCapacity(client,{userId:ownerId,resource:MANAGED_BINARY_RESOURCE},async tx=>({
    included:managedBinaryIncludedBytes(),used:await retainedManagedBinaryBytes(tx,ownerId),
  }));
}
async function refreshSupplementalStorage(client:PrismaClient,ownerId:string) {
  const observedAt=new Date();
  let issue:Parameters<typeof storageDiagnostic>[1]="inaccessible";
  const usage=await readOwnedStandaloneDatabaseUsage(client,ownerId,undefined,value=>{issue=value;});
  if(usage.state==="unavailable") {
    const last=await client.platformResourceAccount.findUnique({where:{userId_resource:{userId:ownerId,resource:MANAGED_BINARY_RESOURCE}},select:{applicationObservedAt:true}}).catch(()=>null);
    storageDiagnostic("database",issue,last?.applicationObservedAt);
  }else try{
    await reconcileAccountStorage(client,ownerId,{database:{bytes:BigInt(usage.bytes!),observedAt}});
  }catch(error){storageDiagnostic("database",error instanceof Error&&error.message==="RESOURCE_STALE_MEASUREMENT"?"stale":"inconsistent",observedAt);}
  let publishedBytes:string|null=null;
  try{
    const {createZoeBuildPublishInventoryReader}=await import("./cloudflareR2MediaServer");
    let reader:ReturnType<typeof createZoeBuildPublishInventoryReader>|undefined;
    publishedBytes=await reconcilePublishedStorage(client,ownerId,key=>(reader??=createZoeBuildPublishInventoryReader()).stat(key));
  }catch(error){storageDiagnostic("publication",error instanceof Error&&error.message==="NATIVE_STORAGE_PUBLISH_SCOPE_INVALID"?"inconsistent":"inaccessible");}
  return {usage,publishedBytes};
}
export async function readNativeStorageInventory(client:PrismaClient,ownerId:string) {
  const {usage,publishedBytes}=await refreshSupplementalStorage(client,ownerId);
  const snapshot=await readNativeRetainedStorageInventory(client,ownerId);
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
export async function advanceStorageMeasurements(client:PrismaClient,cursor:string){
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
   )
   SELECT owner,bool_or(preview) AS preview,bool_or(supplemental) AS supplemental FROM candidates
   WHERE owner COLLATE "C">${cursor} GROUP BY owner ORDER BY owner COLLATE "C" LIMIT 4`;
 for(const {owner,preview,supplemental} of owners){
   if(preview)try{
     const {controlOwnedPreviews}=await import("./controlOwnedPreviews");
     const result=await controlOwnedPreviews(owner,{action:"list"});
     if(!result||!("storageMeasured" in result)||!result.storageMeasured)storageDiagnostic("preview","inconsistent");
   }catch{storageDiagnostic("preview","inaccessible");}
   if(supplemental)try{
     await refreshSupplementalStorage(client,owner);
   }catch{storageDiagnostic("inventory","inaccessible");}
   if(supplemental)try{
     const {reconcilePendingUpload}=await import("./managedBinaryUploadJournal");
     const {readManagedBinaryR2Object}=await import("./managedBinaryR2Read");
     const issue=await reconcilePendingUpload(client,owner,readManagedBinaryR2Object);
     if(issue)storageDiagnostic("upload",issue);
   }catch{storageDiagnostic("reservation","inaccessible");}
 }
 return owners.length===4?owners[3]!.owner:"";
}

/** Authenticated candidate readiness. No owner data leaves this service. */
export async function verifyStorageMeasurementSchema(){
 const {prisma}=await import("@zoeskoul/platform-server/prisma");
 await prisma.platformResourceAccount.findFirst({select:{previewBytes:true,previewPendingBytes:true,
   previewObservedAt:true,applicationDatabaseBytes:true,applicationObservedAt:true}});
}
