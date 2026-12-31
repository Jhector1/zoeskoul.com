import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {acquireZoeOriginalMultipartWorkerOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {BuildMediaStorageError,BuildMediaContractError,LOCAL_ORIGINAL_VARIANT_MAX_PIXELS,BUILD_MEDIA_OPTIMIZATION_MAX_BYTES} from "@zoeskoul/build-application";
import {createOwnedOriginalMultipartService,promoteOwnedBoundedOriginalMultipart} from "./zoeOriginalMultipartServer";
import {createPrismaOriginalMultipartJournal,settleCanceledOriginalMultipart} from "./prismaOriginalMultipartJournal";
import {createZoeBuildOriginalMultipartStore,createZoeBuildNativeReclamationStore} from "./cloudflareR2MediaServer";
import {retireObject} from "@zoeskoul/storage-client/client";
import {confirmOriginalMultipartCancellation} from "./cancelOriginalMultipart";
import {advanceOwnedCompletedOriginalPurge} from "./ownedOriginalPurge";
import {MediaHttpError} from "./privateMediaTransport";
const rejectionCodes=new Set(["BUILD_PROJECT_FILE_INVALID","BUILD_MEDIA_SIZE_INVALID","BUILD_MEDIA_SIGNATURE_INVALID","BUILD_MEDIA_VIDEO_STRUCTURE_INVALID","BUILD_MEDIA_VIDEO_METADATA_INVALID","BUILD_MEDIA_IMAGE_DECODE_INVALID","BUILD_MEDIA_MULTIPART_INSPECTOR_REQUIRED"]);
function deterministicRejection(error:unknown){
 return ((error instanceof BuildMediaStorageError||error instanceof BuildMediaContractError||error instanceof MediaHttpError)&&rejectionCodes.has(error.code))||error instanceof Error&&error.message==="BUILD_MEDIA_MULTIPART_DIGEST_MISMATCH";
}
// The retained ready original is the durable work source. A ready variant or
// existing optimization attempt excludes re-dispatch. CPU-only failures can
// be retried later without losing the original or reserving phantom bytes.
let thumbCursor="",nextThumbScan=0;
const thumbCooldown=new Map<string,number>();
async function advanceOriginalThumbnail(check:()=>Promise<void>){
 if(process.env.ZOEBUILD_GENERATION_WORKER_PROCESS!=="1"||Date.now()<nextThumbScan)return;
 nextThumbScan=Date.now()+10_000;
 const rows=await prisma.$queryRaw<Array<{id:string;ownerId:string;buildProjectId:string;origin:"uploaded"|"generated"}>>`
 SELECT a.id,a.origin,a."ownerId",a."buildProjectId" FROM "BuildMediaAsset" a
 JOIN "BuildProject" b ON b.id=a."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
 WHERE a.id>${thumbCursor} AND a.kind='image' AND a.origin IN ('uploaded','generated') AND a.visibility='private' AND a.state='ready' AND a."trashedAt" IS NULL
 AND b.status<>'archived' AND c."archivedAt" IS NULL AND c."ownerId"=a."ownerId"
 AND a."mimeType" IN ('image/png','image/jpeg','image/webp') AND a."byteLength">0 AND a."byteLength"<=${BigInt(BUILD_MEDIA_OPTIMIZATION_MAX_BYTES)}
 AND a.width BETWEEN 1 AND 16384 AND a.height BETWEEN 1 AND 16384 AND a.width::bigint*a.height<=${BigInt(LOCAL_ORIGINAL_VARIANT_MAX_PIXELS)}
 AND NOT EXISTS(SELECT 1 FROM "BuildMediaVariant" v WHERE v."sourceAssetId"=a.id AND v."ownerId"=a."ownerId" AND v."buildProjectId"=a."buildProjectId" AND v."sourceSha256"=a.sha256 AND v."profileId"='image-thumb-v1')
 AND NOT EXISTS(SELECT 1 FROM "BuildMediaOptimizationAttempt" t WHERE t.identity='project-media-variants/'||a."ownerId"||'/'||a."buildProjectId"||'/'||a.id||'/'||a.sha256||'/image-thumb-v1')
 ORDER BY a.id LIMIT 1`;
 const row=rows[0];if(!row){thumbCursor="";return;}
 thumbCursor=row.id;
 if((thumbCooldown.get(row.id)??0)>Date.now())return;
 // Limit repeated decode attempts in this process; durable uncertain storage
 // attempts are never replayed even after a restart.
 if(thumbCooldown.size>=256)thumbCooldown.delete(thumbCooldown.keys().next().value!);
 thumbCooldown.set(row.id,Date.now()+300_000);
 await check();
 const {ensureZoePrivateMediaVariant}=await import("./zoeMediaOptimizationServer");
 const {localAgentImageOptimizer,localAgentImageVariantInspector}=await import("./zoeAgentImageExecution");
 try{await ensureZoePrivateMediaVariant({userId:row.ownerId,buildProjectId:row.buildProjectId,assetId:row.id,profileId:"image-thumb-v1",provider:localAgentImageOptimizer,inspector:localAgentImageVariantInspector,...(row.origin==="uploaded"?{localOriginal:true as const}:{}),libraryThumbnail:{checkExecution:check}});}
 catch(error){
  await check();
  const code=error instanceof BuildMediaStorageError||error instanceof BuildMediaContractError||error instanceof MediaHttpError?error.code:"UNAVAILABLE";
  console.warn("[ZOE-THUMBNAIL-DIAG]",{stage:"variant",code:/^BUILD_MEDIA_[A-Z_]{1,64}$/.test(code)?code:"UNAVAILABLE",retry:"cooldown"});
 }
}
/** One bounded, server-owned completion lane. No browser lifetime or AI funding.
 * Journal claims are idempotent; an interrupted readback retains the hold. */
export async function advanceDueOriginalMultipart(){
 const lock=await acquireZoeOriginalMultipartWorkerOwnership();
 if(!lock)return;
 try{
 await lock.check();
 try{await advanceOwnedCompletedOriginalPurge(lock.check);}catch{await lock.check();console.warn("[ZOE-ORIGINAL-MULTIPART] completed original purge deferred; used storage retained");}
 const rows=await prisma.buildMediaMultipartUpload.findMany({where:{OR:[{phase:{in:["completing","verified","canceling","rejected"]}},{phase:"starting",updatedAt:{lt:new Date(Date.now()-120_000)}}],asset:{origin:"uploaded",visibility:"private",state:"pending"}},orderBy:[{updatedAt:"asc"},{assetId:"asc"}],take:1,select:{assetId:true,phase:true,updatedAt:true,asset:{select:{ownerId:true,buildProjectId:true}}}});
 if(!rows.length)await advanceOriginalThumbnail(lock.check);
 for(const row of rows){
  const scope=row.asset;
  // The dedicated session lock serializes replicas. Exact journal phases
  // and immutable identities remain authoritative if the session is lost.
  await lock.check();
  const claimed=await prisma.buildMediaMultipartUpload.updateMany({where:{assetId:row.assetId,phase:row.phase,updatedAt:row.updatedAt},data:{updatedAt:new Date()}});
  if(claimed.count!==1)continue;
  try{
   await lock.check();
   if(row.phase==="starting"){await createOwnedOriginalMultipartService().start(scope,row.assetId);continue;}
   if(row.phase==="rejected"){
    await createPrismaOriginalMultipartJournal().withLocked(scope,row.assetId,async tx=>{
     if(tx.session.phase==="rejected"&&tx.session.uploadId)await tx.setPhase("canceling",tx.session.uploadId);
    });continue;
   }
   if(row.phase==="canceling"){
    const journal=createPrismaOriginalMultipartJournal();
    const s=await journal.withLocked(scope,row.assetId,async tx=>tx.session);
    if(process.env.ZOESTORAGE_INTERNAL_URL!==undefined){
     if(!s.uploadId||s.phase!=="canceling")throw Error("STORAGE_CANCELLATION_INVALID");
     await lock.check();
     await retireObject({...s.scope,action:"cancel",assetId:s.assetId,writeId:s.writeId,uploadId:s.uploadId,byteLength:s.byteLength,sha256:s.sha256});
    }else await confirmOriginalMultipartCancellation(s,{...createZoeBuildOriginalMultipartStore(),...createZoeBuildNativeReclamationStore()},lock.check);
    await lock.check();
    await settleCanceledOriginalMultipart(scope,s);continue;
   }
   if(row.phase==="completing")await createOwnedOriginalMultipartService().complete(scope,row.assetId,lock.check);
   await promoteOwnedBoundedOriginalMultipart(scope,row.assetId,lock.check);
  }catch(error){
   // A lost worker session is not file-format rejection.
   await lock.check();
   if(row.phase!=="canceling"&&row.phase!=="rejected"&&deterministicRejection(error)){
    await createPrismaOriginalMultipartJournal().withLocked(scope,row.assetId,async tx=>{
     if(["completing","verified"].includes(tx.session.phase)&&tx.session.uploadId)await tx.setPhase("canceling",tx.session.uploadId);
    }).catch(()=>{});
   }
   const rejection=deterministicRejection(error);
   const code=rejection?(error instanceof BuildMediaStorageError||error instanceof BuildMediaContractError||error instanceof MediaHttpError?error.code:"BUILD_MEDIA_MULTIPART_DIGEST_MISMATCH"):"DEFERRED";
   console.warn("[ZOE-ORIGINAL-MULTIPART] work deferred or rejected; storage reservation retained",{code,assetId:row.assetId});
  }
 }
 }finally{await lock.close();}
}
