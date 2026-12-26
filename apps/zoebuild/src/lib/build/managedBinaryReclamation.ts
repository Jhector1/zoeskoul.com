import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {lockPlatformResourceAccount} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {MANAGED_BINARY_RESOURCE} from "./managedBinaryResource";
import {validateServerVerifiedBinaryAsset} from "./managedBinaryRevision";

const AGE_MS=15*60*1000;
const BATCH=3;
type DeletePort={removeNative(key:string):Promise<void>};

/** Only settled, uploaded-but-never-committed objects on a permanently stale
 * base are eligible. A missing PUT after a timeout is NOT evidence of absence.
 * The source CAS is monotonic, so a stale uploaded intent cannot be committed.
 * The existing journal remains durable through DELETE and retry; no R2 I/O
 * runs in a database transaction. Duplicate DELETEs are idempotent and the
 * account lock serializes the final debit. */
export async function reclaimStaleManagedBinaryUploads(client:PrismaClient, ownerId:string, store:DeletePort) {
 if(!ownerId)throw Error("MANAGED_RECLAIM_OWNER_INVALID");
 const scope={userId:ownerId,resource:MANAGED_BINARY_RESOURCE};
 const cutoff=new Date(Date.now()-AGE_MS);
 const candidates=await client.$queryRaw<Array<{assetId:string}>>`
   SELECT i."assetId" FROM "BuildManagedBinaryUploadIntent" i
   JOIN "BuildProject" b ON b.id=i."buildProjectId"
   JOIN "CodeProject" c ON c.id=b."codeProjectId"
   JOIN "PlatformResourceReservation" r ON r."userId"=i."ownerId"
     AND r."resource"='build_managed_binary_bytes'::"PlatformResourceKey" AND r."operationKey"=i."assetId"
   WHERE i."ownerId"=${ownerId} AND c."ownerId"=${ownerId}
     AND i.state='uploaded' AND i."updatedAt" <= ${cutoff}
     AND c."currentVersion">i."plannedBaseVersion"
     AND r.state='settled' AND r."settledUnits"=i."byteLength"
     AND i."assetId" ~ '^asset_[0-9a-f]{32}$'
     AND NOT EXISTS(SELECT 1 FROM "BuildManagedBinaryRevision" m WHERE m."buildProjectId"=i."buildProjectId"
       AND (m.manifest @> jsonb_build_object('bindings',jsonb_build_array(jsonb_build_object('assetId',i."assetId")))
         OR m.manifest @> jsonb_build_object('bindings',jsonb_build_array(jsonb_build_object('variant',jsonb_build_object('sourceAssetId',i."assetId"))))
         OR m.manifest @> jsonb_build_object('bindings',jsonb_build_array(jsonb_build_object('objectKey',i."objectKey")))))
     AND NOT EXISTS(SELECT 1 FROM "BuildMediaAsset" a WHERE a."objectKey"=i."objectKey" OR a.id=i."assetId")
   ORDER BY i."updatedAt",i."assetId" LIMIT ${BATCH}`;
 async function eligible(tx:Prisma.TransactionClient,assetId:string) {
   const row=await tx.buildManagedBinaryUploadIntent.findFirst({where:{assetId,ownerId,state:"uploaded",updatedAt:{lte:cutoff}},
     include:{buildProject:{select:{codeProject:{select:{ownerId:true,currentVersion:true}}}}}});
   if(!row||row.buildProject.codeProject.ownerId!==ownerId||row.buildProject.codeProject.currentVersion<=row.plannedBaseVersion)return null;
   if(!/^asset_[a-f0-9]{32}$/.test(row.assetId))return null;
   validateServerVerifiedBinaryAsset(row,{ownerId,buildProjectId:row.buildProjectId});
   const reservation=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:{...scope,operationKey:assetId}}});
   if(reservation?.state!=="settled"||reservation.settledUnits!==BigInt(row.byteLength))return null;
   // Fail closed if any immutable manifest or gallery record references this key.
   const [reference]=await tx.$queryRaw<Array<{present:boolean}>>`
     SELECT EXISTS(SELECT 1 FROM "BuildManagedBinaryRevision" WHERE "buildProjectId"=${row.buildProjectId}
       AND (manifest @> ${JSON.stringify({bindings:[{assetId:row.assetId}]})}::jsonb
         OR manifest @> ${JSON.stringify({bindings:[{variant:{sourceAssetId:row.assetId}}]})}::jsonb
         OR manifest @> ${JSON.stringify({bindings:[{objectKey:row.objectKey}]})}::jsonb)) AS present`;
   if(!reference||reference.present||await tx.buildMediaAsset.count({where:{OR:[{objectKey:row.objectKey},{id:row.assetId}]}}))return null;
   return row;
 }
 let reclaimedBytes=0n,reclaimedObjects=0,failedObjects=0;
 for(const {assetId} of candidates){
   try{
     const row=await client.$transaction(async tx=>{
       const account=await lockPlatformResourceAccount(tx,scope);
       const intent=await eligible(tx,assetId);
       return intent&&account.usedUnits>=BigInt(intent.byteLength)?intent:null;
     },{isolationLevel:"ReadCommitted"});
     if(!row)continue;
     await store.removeNative(row.objectKey);
     const bytes=await client.$transaction(async tx=>{
       const account=await lockPlatformResourceAccount(tx,scope);
       const intent=await eligible(tx,assetId);
       if(!intent)return 0n; // another worker finished, or safety predicates changed
       if(intent.objectKey!==row.objectKey||intent.byteLength!==row.byteLength||account.usedUnits<BigInt(intent.byteLength))throw Error("MANAGED_RECLAIM_ACCOUNT_CONFLICT");
       const removed=await tx.buildManagedBinaryUploadIntent.deleteMany({where:{assetId,ownerId,state:"uploaded",objectKey:row.objectKey}});
       if(removed.count!==1)throw Error("MANAGED_RECLAIM_INTENT_CONFLICT");
       await tx.platformResourceAccount.update({where:{userId_resource:scope},data:{usedUnits:{decrement:BigInt(intent.byteLength)}}});
       // Retain the settled reservation as the immutable operation audit.
       return BigInt(intent.byteLength);
     },{isolationLevel:"ReadCommitted"});
     if(bytes>0n){reclaimedBytes+=bytes;reclaimedObjects++;}
   }catch{failedObjects++;} // preserve journal/charge on an ambiguous result
 }
 return {reclaimedBytes:reclaimedBytes.toString(),reclaimedObjects,failedObjects,batchLimit:BATCH};
}
