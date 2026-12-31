import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {MANAGED_BINARY_RESOURCE,lockPlatformResourceAccount} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {buildMediaObjectKey,originalMediaByteLengthFromDatabase} from "@zoeskoul/build-application";
import {FILE_ORGANIZATION_PROVIDER} from "./projectFileOrganization";
import {GENERATION_SUBMISSION_KIND} from "./zoeGenerationSubmissionJournal";
import {lockProjectMediaReferences} from "./lockProjectMediaReferences";
import {isProjectTrashTimestamp} from "./projectFileOrganizationContract";
import {MediaHttpError} from "./privateMediaTransport";
import {createZoeBuildOriginalMultipartStore,createZoeBuildNativeReclamationStore} from "./cloudflareR2MediaServer";
import {verifyCompletedOriginalPurge,type CompletedOriginalPurgePort} from "./verifyCompletedOriginalPurge";
import {retireObject} from "@zoeskoul/storage-client/client";
import type {MultipartScope} from "./durableOriginalMultipart";
const idPattern=/^asset_[a-f0-9]{32}$/;
const unavailable=()=>new MediaHttpError(409,"BUILD_MEDIA_PURGE_REFERENCED_OR_UNPROVEN");
const conflict=()=>new MediaHttpError(409,"BUILD_MEDIA_PURGE_CONFLICT");
const operation=(scope:MultipartScope,assetId:string)=>({userId:scope.ownerId,resource:MANAGED_BINARY_RESOURCE,operationKey:`media-upload:${assetId}`});
const accountScope=(scope:MultipartScope)=>({userId:scope.ownerId,resource:MANAGED_BINARY_RESOURCE});
const txOptions={isolationLevel:"ReadCommitted" as const,timeout:15_000};
async function lockProject(tx:Prisma.TransactionClient,scope:MultipartScope){
 const codeId=await lockProjectMediaReferences(tx,scope);
 if(!codeId)throw new MediaHttpError(404,"BUILD_MEDIA_NOT_FOUND");
 return codeId;
}
// All these checks run after the project reference-write fence and account
// lock. Older opaque payloads cannot have read this newly admitted identity;
// later opaque records are conservatively retained, not guessed unreferenced.
async function ensureUnreferenced(tx:Prisma.TransactionClient,scope:MultipartScope,asset:{id:string;objectKey:string;sha256:string;createdAt:Date},codeId:string){
 const p=scope.buildProjectId,id=asset.id,key=asset.objectKey,at=asset.createdAt;
 const [row]=await tx.$queryRaw<Array<{blocked:boolean}>>`
 SELECT (
  EXISTS(SELECT 1 FROM "BuildMediaAsset" WHERE id=${id} AND "sourceTrashVersion" IS NOT NULL) OR
  EXISTS(SELECT 1 FROM "BuildMediaVariant" WHERE "sourceAssetId"=${id} OR "objectKey"=${key}) OR
  EXISTS(SELECT 1 FROM "BuildMediaOptimizationAttempt" WHERE "sourceAssetId"=${id}) OR
  EXISTS(SELECT 1 FROM "BuildMediaGenerationJob" WHERE "assetId"=${id}) OR
  EXISTS(SELECT 1 FROM "BuildManagedBinaryUploadIntent" WHERE "assetId"=${id} OR "objectKey"=${key}) OR
  EXISTS(SELECT 1 FROM "BuildManagedBinaryRevision" WHERE "buildProjectId"=${p} AND strpos(manifest::text,${id})>0) OR
  EXISTS(SELECT 1 FROM "CodeProject" c WHERE c.id=${codeId} AND (strpos(c.workspace::text,${id})>0 OR strpos(coalesce(c.settings::text,''),${id})>0 OR strpos(coalesce(c.meta::text,''),${id})>0 OR strpos(coalesce(c.description,''),${id})>0)) OR
  EXISTS(SELECT 1 FROM "BuildProject" b WHERE b.id=${p} AND strpos(coalesce(b.specification::text,''),${id})>0) OR
  EXISTS(SELECT 1 FROM "CodeProjectRevision" r WHERE r."projectId"=${codeId} AND (strpos(r.snapshot::text,${id})>0 OR strpos(coalesce(r.settings::text,''),${id})>0 OR strpos(coalesce(r.meta::text,''),${id})>0 OR strpos(coalesce(r.note,''),${id})>0)) OR
  EXISTS(SELECT 1 FROM "ZoeBuildChatMessage" WHERE "buildProjectId"=${p} AND strpos(text,${id})>0) OR
  EXISTS(SELECT 1 FROM "ZoeBuildChatLineage" WHERE "buildProjectId"=${p} AND (strpos(meta::text,${id})>0 OR strpos(coalesce(note,''),${id})>0)) OR
  -- These sealed, completed command receipts contain only organization
  -- metadata, never a byte dependency. All opaque runs remain protected.
  EXISTS(SELECT 1 FROM "BuildRun" r WHERE r."buildProjectId"=${p}
    AND (status IN ('queued','running') OR "updatedAt">=${at} OR strpos(coalesce(meta::text,''),${id})>0 OR strpos(coalesce(summary,''),${id})>0)
    AND NOT COALESCE(status='succeeded' AND "sourceVersion" IS NULL AND NOT (meta ? 'continuationGrant') AND (
      (provider=${FILE_ORGANIZATION_PROVIDER} AND operation='build' AND r.id ~ '^files:[a-f0-9]{64}$' AND summary IS NULL
       AND meta->>'digest' ~ '^[a-f0-9]{64}$' AND meta->'result' ? 'action' AND meta-'digest'-'result'='{}'::jsonb)
      OR (meta->>'userId'=${scope.ownerId} AND strpos(meta::text,${id})=0 AND strpos(coalesce(summary,''),${id})=0 AND (
       (operation='ai_edit' AND meta->>'kind'='zoe-agent-execution-v1' AND meta->'fileCommandReceipt'->>'terminal'='true'
        AND NOT (meta->'fileCommandReceipt' ?| ARRAY['sourceVersion','replacementOperationId']))
       OR (operation='generate' AND provider=${GENERATION_SUBMISSION_KIND} AND EXISTS(
         SELECT 1 FROM "BuildRun" f WHERE f."buildProjectId"=${p} AND f.operation='ai_edit' AND f.status='succeeded'
           AND f.meta->>'operationId'=r.meta->>'operationId' AND f.meta->>'userId'=${scope.ownerId} AND f.meta->'fileCommandReceipt'->>'terminal'='true'))
      ))
    ),false)) OR
  EXISTS(SELECT 1 FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${p} AND ("updatedAt">=${at} OR strpos(coalesce("commitOutcome"::text,''),${id})>0)) OR
  EXISTS(SELECT 1 FROM "BuildArtifact" WHERE "buildProjectId"=${p} AND "createdAt">=${at}) OR
  EXISTS(SELECT 1 FROM "BuildArtifactFile" f JOIN "BuildArtifact" a ON a.id=f."artifactId" WHERE a."buildProjectId"=${p} AND position(convert_to(${id},'UTF8') in f.content)>0) OR
  EXISTS(SELECT 1 FROM "BuildDeployment" WHERE "buildProjectId"=${p} AND ("updatedAt">=${at} OR strpos(coalesce(meta::text,''),${id})>0)) OR
  EXISTS(SELECT 1 FROM "BuildHostedPublicationOperation" WHERE "buildProjectId"=${p} AND ("completedAt" IS NULL OR "createdAt">=${at})) OR
  EXISTS(SELECT 1 FROM "BuildResource" WHERE "buildProjectId"=${p} AND strpos(coalesce(config::text,''),${id})>0) OR
  EXISTS(SELECT 1 FROM "BuildShopifyMutationReceipt" WHERE "buildProjectId"=${p} AND ("createdAt">=${at} OR "completedAt" IS NULL OR strpos(coalesce(result::text,''),${id})>0)) OR
  EXISTS(SELECT 1 FROM "ZoeBuildCandidateCommerceGrant" WHERE "projectId"=${p} AND ("expiresAt">now() OR "busyToken" IS NOT NULL)) OR
  EXISTS(SELECT 1 FROM "AiCreditResultJournal" WHERE "userId"=${scope.ownerId} AND strpos("idempotencyKey",':'||${p}||':')>0 AND "createdAt">=${at})
 ) AS blocked`;
 if(!row||row.blocked)throw unavailable();
}
async function bumpProjectFence(tx:Prisma.TransactionClient,scope:MultipartScope){
 // A changed tuple forces stale RR/Serializable reference writers to retry.
 const changed=await tx.$executeRaw`UPDATE "BuildProject" SET "updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${scope.buildProjectId}`;
 if(changed!==1)throw conflict();
}
/** Explicit owner request, never automatic trash retention. No remote IO. */
export async function requestOwnedCompletedOriginalPurge(scope:MultipartScope,assetId:string,trashedAt:string,client:PrismaClient=prisma,supportActor?:import("./quickSupport").QuickSupportActor){
 return client.$transaction(async tx=>{
  if(supportActor)await (await import("./quickSupport")).assertProjectFileActor(tx,scope.ownerId,supportActor);
  return requestOwnedCompletedOriginalPurgeInTransaction(tx,scope,assetId,trashedAt);
 },txOptions);
}
export async function requestOwnedCompletedOriginalPurgeInTransaction(tx:Prisma.TransactionClient,scope:MultipartScope,assetId:string,trashedAt:string){
 if(!idPattern.test(assetId)||!isProjectTrashTimestamp(trashedAt))throw new MediaHttpError(400,"BUILD_MEDIA_PURGE_INVALID");
  const account=await lockPlatformResourceAccount(tx,accountScope(scope));
  const codeId=await lockProject(tx,scope);
  const old=await tx.buildMediaOriginalPurge.findUnique({where:{assetId}});
  if(old){if(old.ownerId!==scope.ownerId||old.buildProjectId!==scope.buildProjectId||old.trashedAt.toISOString()!==trashedAt)throw conflict();return {assetId,phase:old.completedAt?"purged" as const:"purging" as const};}
  if(await tx.buildMediaOriginalPurge.count({where:{...scope,completedAt:null}}))throw conflict();
  const locks=await tx.$queryRaw<Array<{id:string}>>`SELECT a.id FROM "BuildMediaAsset" a JOIN "BuildMediaMultipartUpload" u ON u."assetId"=a.id WHERE a.id=${assetId} AND a."ownerId"=${scope.ownerId} AND a."buildProjectId"=${scope.buildProjectId} FOR UPDATE OF a,u`;
  if(locks.length!==1)throw unavailable();
  const asset=await tx.buildMediaAsset.findFirst({where:{...scope,id:assetId,origin:"uploaded",visibility:"private",state:"ready",folderTrashId:null,trashedAt:new Date(trashedAt)},include:{multipartUpload:true}});
  const journal=asset?.multipartUpload;
  if(!asset||!journal||journal.phase!=="ready"||!journal.uploadId||asset.objectKey!==buildMediaObjectKey(scope,assetId,asset.sha256)||asset.providerId!==null||asset.modelId!==null)throw unavailable();
  originalMediaByteLengthFromDatabase(asset.byteLength);
  const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:operation(scope,assetId)}});
  if(!hold||hold.state!=="settled"||hold.maximumUnits!==asset.byteLength||hold.settledUnits!==asset.byteLength||account.usedUnits<asset.byteLength)throw conflict();
  await ensureUnreferenced(tx,scope,asset,codeId);
  await tx.buildMediaOriginalPurge.create({data:{assetId,...scope,objectKey:asset.objectKey,sha256:asset.sha256,byteLength:asset.byteLength,writeId:journal.writeId,uploadId:journal.uploadId,trashedAt:new Date(trashedAt)}});
  const changed=await tx.buildMediaAsset.updateMany({where:{...scope,id:assetId,state:"ready",folderTrashId:null,trashedAt:new Date(trashedAt)},data:{state:"purging"}});
  if(changed.count!==1)throw conflict();
  await bumpProjectFence(tx,scope);
  return {assetId,phase:"purging" as const};
}
/** Internal worker after exact upload and committed object absence. No client
 * supplied evidence. Retain the immutable settled reservation as audit. */
async function settleOwnedCompletedOriginalPurge(scope:MultipartScope,assetId:string,check:()=>Promise<void>,client:PrismaClient){
 await check();
 return client.$transaction(async tx=>{
  const account=await lockPlatformResourceAccount(tx,accountScope(scope));
  const codeId=await lockProject(tx,scope);
  const row=await tx.buildMediaOriginalPurge.findFirst({where:{...scope,assetId}});
  if(!row)throw conflict();if(row.completedAt)return;
  const asset=await tx.buildMediaAsset.findFirst({where:{...scope,id:assetId,state:"purging",origin:"uploaded",visibility:"private",objectKey:row.objectKey,sha256:row.sha256,byteLength:row.byteLength,trashedAt:row.trashedAt},include:{multipartUpload:true}});
  if(!asset||asset.multipartUpload?.phase!=="ready"||asset.multipartUpload.writeId!==row.writeId||asset.multipartUpload.uploadId!==row.uploadId)throw conflict();
  await ensureUnreferenced(tx,scope,asset,codeId);
  const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:operation(scope,assetId)}});
  if(hold?.state!=="settled"||hold.maximumUnits!==row.byteLength||hold.settledUnits!==row.byteLength||account.usedUnits<row.byteLength)throw conflict();
  await check();
  if((await tx.buildMediaMultipartUpload.deleteMany({where:{assetId,phase:"ready",writeId:row.writeId,uploadId:row.uploadId}})).count!==1)throw conflict();
  if((await tx.buildMediaAsset.deleteMany({where:{...scope,id:assetId,state:"purging",objectKey:row.objectKey,byteLength:row.byteLength}})).count!==1)throw conflict();
  await tx.platformResourceAccount.update({where:{userId_resource:accountScope(scope)},data:{usedUnits:{decrement:row.byteLength}}});
  await tx.buildMediaOriginalPurge.update({where:{assetId},data:{completedAt:new Date()}});
  await bumpProjectFence(tx,scope);
 },txOptions);
}
/** One bounded claim per existing exclusive multipart worker tick. An R2
 * error never decrements used storage or removes the durable reference fence. */
export async function advanceOwnedCompletedOriginalPurge(check:()=>Promise<void>,client:PrismaClient=prisma,port:()=>CompletedOriginalPurgePort=()=>({...createZoeBuildOriginalMultipartStore(),...createZoeBuildNativeReclamationStore()}),acquire=acquireZoeGenerationOwnership){
 await check();
 const row=await client.buildMediaOriginalPurge.findFirst({where:{completedAt:null},orderBy:[{updatedAt:"asc"},{assetId:"asc"}]});
 if(!row)return;
 const scope={ownerId:row.ownerId,buildProjectId:row.buildProjectId};
 const projectLock=await acquire(scope.buildProjectId);if(!projectLock)return;
 try{
 const fenced=async()=>{await check();await projectLock.check();};
 await fenced();
 const eligible=await client.$transaction(async tx=>{
  const account=await lockPlatformResourceAccount(tx,accountScope(scope));const codeId=await lockProject(tx,scope);
  const asset=await tx.buildMediaAsset.findFirst({where:{...scope,id:row.assetId,state:"purging",origin:"uploaded",visibility:"private",objectKey:row.objectKey,byteLength:row.byteLength,sha256:row.sha256,trashedAt:row.trashedAt},include:{multipartUpload:true}});
  if(!asset||asset.multipartUpload?.phase!=="ready"||asset.multipartUpload.writeId!==row.writeId||asset.multipartUpload.uploadId!==row.uploadId||row.objectKey!==buildMediaObjectKey(scope,row.assetId,row.sha256))throw conflict();
  await ensureUnreferenced(tx,scope,asset,codeId);
  const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:operation(scope,row.assetId)}});
  if(hold?.state!=="settled"||hold.maximumUnits!==row.byteLength||hold.settledUnits!==row.byteLength||account.usedUnits<row.byteLength)throw conflict();
  await fenced();
  const claim=await tx.buildMediaOriginalPurge.updateMany({where:{assetId:row.assetId,completedAt:null,updatedAt:row.updatedAt},data:{updatedAt:new Date()}});
  return claim.count===1;
 },txOptions);
 if(!eligible)return;
 if(process.env.ZOESTORAGE_INTERNAL_URL!==undefined){
  await fenced();
  await retireObject({...scope,action:"purge",assetId:row.assetId,writeId:row.writeId,uploadId:row.uploadId,
   byteLength:originalMediaByteLengthFromDatabase(row.byteLength),sha256:row.sha256});
 }else await verifyCompletedOriginalPurge({key:row.objectKey,writeId:row.writeId,uploadId:row.uploadId,byteLength:originalMediaByteLengthFromDatabase(row.byteLength)},port(),fenced);
 await settleOwnedCompletedOriginalPurge(scope,row.assetId,fenced,client);
 }finally{await projectLock.close();}
}
