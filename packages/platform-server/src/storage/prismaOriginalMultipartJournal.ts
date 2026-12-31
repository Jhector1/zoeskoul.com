import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {MANAGED_BINARY_RESOURCE,ensureManagedBinaryResourceAccount,lockPlatformResourceAccount,reservePlatformResourceInTransaction,finishPlatformResourceInTransaction} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {originalMediaByteLengthFromDatabase,parseBuildMediaAsset} from "@zoeskoul/storage-core/catalog";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {MediaHttpError} from "@zoeskoul/storage-core/error";
import {sameMultipartAdmission,type MultipartAdmission,type MultipartJournal,type MultipartLocked,type MultipartPart,type MultipartPhase,type MultipartScope,type MultipartSession} from "@zoeskoul/storage-core/durableOriginalMultipart";

type Tx=Prisma.TransactionClient;
const conflict=()=>new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CONFLICT");
const missing=()=>new MediaHttpError(404,"BUILD_MEDIA_NOT_FOUND");
const operation=(scope:MultipartScope,assetId:string)=>({userId:scope.ownerId,resource:MANAGED_BINARY_RESOURCE,operationKey:`media-upload:${assetId}`});
const scoped=(scope:MultipartScope)=>({ownerId:scope.ownerId,buildProjectId:scope.buildProjectId});
const phases:readonly string[]=["admitted","starting","uploading","completing","verified","ready","canceling","rejected"];
const phaseIs=(value:string):value is MultipartPhase=>phases.includes(value);

async function load(tx:Tx,scope:MultipartScope,assetId:string):Promise<MultipartSession|null>{
 const row=await tx.buildMediaMultipartUpload.findFirst({where:{assetId,asset:scoped(scope)},include:{asset:true}});
 if(!row)return null;
 const a=row.asset;
 if(!phaseIs(row.phase)||a.origin!=="uploaded"||a.visibility!=="private"||a.state!==(row.phase==="ready"?"ready":"pending")||
  (a.kind!=="file"&&a.kind!=="image"&&a.kind!=="video")||a.providerId!==null||a.modelId!==null||
  (row.phase!=="ready"&&(a.trashedAt!==null||a.displayName!==row.requestName||a.folderId!==row.requestFolderId)))throw conflict();
 return {scope,assetId:row.assetId,key:a.objectKey,writeId:row.writeId,phase:row.phase,uploadId:row.uploadId,name:row.requestName,folderId:row.requestFolderId,mimeType:a.mimeType,kind:a.kind,byteLength:originalMediaByteLengthFromDatabase(a.byteLength),sha256:a.sha256};
}
async function lockSession(tx:Tx,scope:MultipartScope,assetId:string){
 await requireWritableMediaProject(tx,scope);
 // Scope is checked in SQL before acquiring a lock. Never lock another owner's
 // journal. This lock serializes claims only, never remote transport.
 const rows=await tx.$queryRaw<Array<{assetId:string}>>`
  SELECT u."assetId" FROM "BuildMediaMultipartUpload" u JOIN "BuildMediaAsset" a ON a.id=u."assetId"
  WHERE u."assetId"=${assetId} AND a."ownerId"=${scope.ownerId} AND a."buildProjectId"=${scope.buildProjectId}
  FOR UPDATE OF u`;
 if(rows.length!==1)throw missing();
 await requireWritableMediaProject(tx,scope);
 const session=await load(tx,scope,assetId);if(!session)throw missing();
 const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:operation(scope,assetId)}});
 if(!hold||hold.maximumUnits!==BigInt(session.byteLength)||hold.state!==(session.phase==="ready"?"settled":"reserved")||hold.settledUnits!==(session.phase==="ready"?BigInt(session.byteLength):0n))throw conflict();
 return session;
}
async function checkFolder(tx:Tx,scope:MultipartScope,folderId:string|null){
 if(folderId!==null){
  const rows=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "BuildProjectFileFolder" WHERE id=${folderId} AND "ownerId"=${scope.ownerId} AND "buildProjectId"=${scope.buildProjectId} FOR KEY SHARE`;
  if(rows.length!==1)throw missing();
 }
}
const readCommitted={isolationLevel:"ReadCommitted" as const};

/** One existing account reservation and one existing catalog identity. The
 * extra tables record only transport state; they do not own storage quota. */
export function createPrismaOriginalMultipartJournal(client:PrismaClient=prisma):MultipartJournal {
 return {
  async admit(input:MultipartAdmission){
   const {scope,assetId}=input,key=operation(scope,assetId);
   return client.$transaction(async tx=>{
    await requireWritableMediaProject(tx,scope);
    await ensureManagedBinaryResourceAccount(tx,scope.ownerId);
    // Canonical order: account lock first; session/artifact locks afterwards.
    await lockPlatformResourceAccount(tx,key);
    await requireWritableMediaProject(tx,scope);
    const existing=await load(tx,scope,assetId);
    if(existing){
     if(!sameMultipartAdmission(existing,input))throw conflict();
     const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:key}});
     if(!hold||hold.maximumUnits!==BigInt(input.byteLength)||hold.state!==(existing.phase==="ready"?"settled":"reserved")||hold.settledUnits!==(existing.phase==="ready"?BigInt(input.byteLength):0n))throw conflict();
     return existing;
    }
    await checkFolder(tx,scope,input.folderId);
    const hold=await reservePlatformResourceInTransaction(tx,{...key,maximumUnits:BigInt(input.byteLength)});
    if(hold.kind==="capacity_required")throw new MediaHttpError(409,"MEDIA_STORAGE_CAPACITY_REQUIRED");
    if(hold.kind==="existing"&&hold.state==="released")throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CANCELED");
    if(hold.kind==="existing"&&hold.state==="settled"&&await tx.buildMediaOriginalPurge.findFirst({where:{assetId,...scoped(scope),completedAt:{not:null},objectKey:input.key,sha256:input.sha256,byteLength:BigInt(input.byteLength)},select:{assetId:true}}))throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CANCELED");
    if(hold.kind!=="reserved")throw conflict(); // missing journal / canceled replay is not a fresh upload
    await tx.buildMediaAsset.create({data:{id:assetId,...scoped(scope),objectKey:input.key,sha256:input.sha256,kind:input.kind,origin:"uploaded",visibility:"private",state:"pending",mimeType:input.mimeType,byteLength:BigInt(input.byteLength),originalFileName:input.kind==="image"?null:input.name,displayName:input.name,folderId:input.folderId}});
    await tx.buildMediaMultipartUpload.create({data:{assetId,writeId:input.writeId,phase:"admitted",requestName:input.name,requestFolderId:input.folderId}});
    return {...input,phase:"admitted",uploadId:null};
   },readCommitted);
  },
  async withLocked<T>(scope:MultipartScope,assetId:string,run:(locked:MultipartLocked)=>Promise<T>){
   return client.$transaction(async tx=>{
    const session=await lockSession(tx,scope,assetId);
    const where=(partNumber:number)=>({assetId_partNumber:{assetId,partNumber}});
    const select={partNumber:true,byteLength:true,sha256:true,etag:true} as const;
    return run({session,
     findPart:partNumber=>tx.buildMediaMultipartPart.findUnique({where:where(partNumber),select}),
     listParts:()=>tx.buildMediaMultipartPart.findMany({where:{assetId},orderBy:{partNumber:"asc"},select}),
     async insertPart(part:MultipartPart){await tx.buildMediaMultipartPart.create({data:{assetId,...part}});await tx.buildMediaMultipartUpload.update({where:{assetId},data:{updatedAt:new Date()}});},
     async recordPart(partNumber:number,etag:string){await tx.buildMediaMultipartPart.update({where:where(partNumber),data:{etag}});await tx.buildMediaMultipartUpload.update({where:{assetId},data:{updatedAt:new Date()}});},
     async setPhase(phase:MultipartPhase,uploadId:string|null){await tx.buildMediaMultipartUpload.update({where:{assetId},data:{phase,uploadId}});},
    });
   },readCommitted);
  },
 };
}

/** Only a never-dispatched session may release its hold without R2 evidence.
 * Starting, uploading, completing and verified states need remote reconciliation.
 * A released request identity is terminal; the caller must use a new request ID. */
export async function cancelUnstartedOriginalMultipart(scope:MultipartScope,assetId:string,client:PrismaClient=prisma){
 const key=operation(scope,assetId);
 return client.$transaction(async tx=>{
  await requireWritableMediaProject(tx,scope);
  await lockPlatformResourceAccount(tx,key);
  const s=await lockSession(tx,scope,assetId);
  if(s.phase!=="admitted"||s.uploadId!==null||await tx.buildMediaMultipartPart.count({where:{assetId}})!==0)throw conflict();
  return releaseCanceledPending(tx,scope,s);
 },readCommitted);
}

async function releaseCanceledPending(tx:Tx,scope:MultipartScope,s:MultipartSession){
 const key=operation(scope,s.assetId),assetId=s.assetId;
  const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:key}});
  if(!hold||hold.state!=="reserved"||hold.maximumUnits!==BigInt(s.byteLength)||hold.settledUnits!==0n)throw conflict();
  await tx.buildMediaMultipartUpload.delete({where:{assetId}});
  const removed=await tx.buildMediaAsset.deleteMany({where:{id:assetId,...scoped(scope),origin:"uploaded",visibility:"private",state:"pending",objectKey:s.key,sha256:s.sha256,byteLength:BigInt(s.byteLength)}});
  if(removed.count!==1)throw conflict();
  await finishPlatformResourceInTransaction(tx,{...key,outcome:"released"});
  return {assetId,phase:"canceled" as const};
}

/** Explicit cancellation is serialized with part and completion claims. A
 * known upload may be aborted, or a verified/rejected pending original removed.
 * Starting and completing states are uncertain: never release their holds. */
export async function requestOwnedOriginalMultipartCancellation(scope:MultipartScope,assetId:string,client:PrismaClient=prisma){
 const key=operation(scope,assetId);
 return client.$transaction(async tx=>{
  await requireWritableMediaProject(tx,scope);
  await lockPlatformResourceAccount(tx,key);
  const s=await lockSession(tx,scope,assetId);
  if(s.phase==="admitted"&&s.uploadId===null&&await tx.buildMediaMultipartPart.count({where:{assetId}})===0)return releaseCanceledPending(tx,scope,s);
  if(s.phase==="canceling")return {assetId,phase:"canceling" as const};
  if(!["uploading","verified","rejected"].includes(s.phase)||!s.uploadId)throw conflict();
  await tx.buildMediaMultipartUpload.update({where:{assetId},data:{phase:"canceling"}});
  return {assetId,phase:"canceling" as const};
 },readCommitted);
}

/** Only the trusted worker calls this after confirming the exact remote
 * upload and committed object are absent. Never exposed as an HTTP command. */
export async function settleCanceledOriginalMultipart(scope:MultipartScope,expected:MultipartSession,client:PrismaClient=prisma){
 return client.$transaction(async tx=>{
  await requireWritableMediaProject(tx,scope);
  await lockPlatformResourceAccount(tx,operation(scope,expected.assetId));
  const s=await lockSession(tx,scope,expected.assetId);
  if(s.phase!=="canceling"||s.writeId!==expected.writeId||s.uploadId!==expected.uploadId||!sameMultipartAdmission(s,expected))throw conflict();
  return releaseCanceledPending(tx,scope,s);
 },readCommitted);
}

/** Internal promotion after a trusted inspector has read the verified original.
 * This does not accept metadata from a browser route. The shared media parser
 * still enforces current format/size contracts; Q does not activate big uploads.
 * Existing ledger settlement and ready catalog state are one DB transaction. */
export async function promoteInspectedOriginalMultipart(scope:MultipartScope,assetId:string,inspected:Readonly<{width:number|null;height:number|null;durationMs:number|null}>,client:PrismaClient=prisma){
 const key=operation(scope,assetId);
 return client.$transaction(async tx=>{
  await requireWritableMediaProject(tx,scope);
  await lockPlatformResourceAccount(tx,key);
  const s=await lockSession(tx,scope,assetId);
  if(s.phase!=="verified"&&s.phase!=="ready")throw conflict();
  const asset=parseBuildMediaAsset({id:assetId,scope,kind:s.kind,origin:"uploaded",visibility:"private",state:"ready",sha256:s.sha256,objectKey:s.key,mimeType:s.mimeType,byteLength:s.byteLength,
   width:inspected.width,height:inspected.height,durationMs:inspected.durationMs,altText:null,providerId:null,modelId:null,...(s.kind==="image"?{}:{originalFileName:s.name})},scope);
  const hold=await tx.platformResourceReservation.findUnique({where:{userId_resource_operationKey:key}});
  if(!hold||hold.maximumUnits!==BigInt(s.byteLength)||hold.state!==(s.phase==="ready"?"settled":"reserved")||hold.settledUnits!==(s.phase==="ready"?BigInt(s.byteLength):0n))throw conflict();
  if(s.phase==="ready"){
   const current=await tx.buildMediaAsset.findUnique({where:{id:assetId}});
   if(!current||current.width!==asset.width||current.height!==asset.height||current.durationMs!==asset.durationMs)throw conflict();
   return asset;
  }
  await checkFolder(tx,scope,s.folderId);
  const result=await tx.buildMediaAsset.updateMany({where:{id:assetId,...scoped(scope),origin:"uploaded",visibility:"private",state:"pending",objectKey:s.key,sha256:s.sha256,kind:s.kind,mimeType:s.mimeType,byteLength:BigInt(s.byteLength),width:null,height:null,durationMs:null,trashedAt:null},data:{state:"ready",width:asset.width,height:asset.height,durationMs:asset.durationMs}});
  if(result.count!==1)throw conflict();
  await finishPlatformResourceInTransaction(tx,{...key,outcome:"settled",actualUnits:BigInt(s.byteLength)});
  await tx.buildMediaMultipartUpload.update({where:{assetId},data:{phase:"ready"}});
  return asset;
 },readCommitted);
}

/** Owner-scoped snapshot of unresolved sessions, including holds left by a
 * closed browser. A receipt is informational: cancellation rechecks the exact
 * journal and reservation under its existing locks. No storage credentials. */
export async function listOwnedOriginalMultipartPending(scope:MultipartScope,cursor:string|null,client:PrismaClient=prisma){
 if(cursor!==null&&!/^asset_[a-f0-9]{32}$/.test(cursor))throw new MediaHttpError(400,"BUILD_MEDIA_MULTIPART_INVALID");
 return client.$transaction(async tx=>{
  await requireWritableMediaProject(tx,scope);
  const rows=await tx.$queryRaw<Array<{assetId:string;phase:string;name:string;folderId:string|null;mimeType:string;byteLength:bigint;receivedBytes:bigint}>>`
   SELECT u."assetId",CASE WHEN a.state='purging' THEN 'purging' ELSE u.phase END AS phase,CASE WHEN a.state='purging' THEN COALESCE(a."displayName",u."requestName") ELSE u."requestName" END AS name,CASE WHEN a.state='purging' THEN a."folderId" ELSE u."requestFolderId" END AS "folderId",a."mimeType",a."byteLength",
    COALESCE((SELECT SUM(p."byteLength") FROM "BuildMediaMultipartPart" p WHERE p."assetId"=u."assetId" AND p.etag IS NOT NULL),0)::bigint AS "receivedBytes"
   FROM "BuildMediaMultipartUpload" u JOIN "BuildMediaAsset" a ON a.id=u."assetId"
   WHERE a."ownerId"=${scope.ownerId} AND a."buildProjectId"=${scope.buildProjectId} AND a.origin='uploaded' AND a.visibility='private' AND (a.state='pending' OR (a.state='purging' AND u.phase='ready'))
    AND u."assetId">${cursor??""} ORDER BY u."assetId" ASC LIMIT 41`;
  const sessions=rows.slice(0,40).map(row=>{
   const {byteLength,receivedBytes,...rest}=row;
   if((!phaseIs(row.phase)&&row.phase!=="purging")||row.phase==="ready"||receivedBytes<0n||receivedBytes>byteLength)throw conflict();
   return {...rest,byteLength:originalMediaByteLengthFromDatabase(byteLength),receivedBytes:Number(receivedBytes)};
  });
  return {sessions,nextCursor:rows.length>40?sessions.at(-1)!.assetId:null};
 },{isolationLevel:"ReadCommitted"});
}
