import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {acquireZoeOriginalMultipartWorkerOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {BuildMediaStorageError,BuildMediaContractError} from "@zoeskoul/build-application";
import {createOwnedOriginalMultipartService,promoteOwnedBoundedOriginalMultipart} from "./zoeOriginalMultipartServer";
import {createPrismaOriginalMultipartJournal,settleCanceledOriginalMultipart} from "./prismaOriginalMultipartJournal";
import {createZoeBuildOriginalMultipartStore,createZoeBuildNativeReclamationStore} from "./cloudflareR2MediaServer";
import {confirmOriginalMultipartCancellation} from "./cancelOriginalMultipart";
import {advanceOwnedCompletedOriginalPurge} from "./ownedOriginalPurge";
import {MediaHttpError} from "./privateMediaTransport";
const rejectionCodes=new Set(["BUILD_PROJECT_FILE_INVALID","BUILD_MEDIA_SIZE_INVALID","BUILD_MEDIA_SIGNATURE_INVALID","BUILD_MEDIA_VIDEO_STRUCTURE_INVALID","BUILD_MEDIA_VIDEO_METADATA_INVALID","BUILD_MEDIA_IMAGE_DECODE_INVALID","BUILD_MEDIA_MULTIPART_INSPECTOR_REQUIRED"]);
function deterministicRejection(error:unknown){
 return ((error instanceof BuildMediaStorageError||error instanceof BuildMediaContractError||error instanceof MediaHttpError)&&rejectionCodes.has(error.code))||error instanceof Error&&error.message==="BUILD_MEDIA_MULTIPART_DIGEST_MISMATCH";
}
/** One bounded, server-owned completion lane. No browser lifetime or AI funding.
 * Journal claims are idempotent; an interrupted readback retains the hold. */
export async function advanceDueOriginalMultipart(){
 const lock=await acquireZoeOriginalMultipartWorkerOwnership();
 if(!lock)return;
 try{
 await lock.check();
 try{await advanceOwnedCompletedOriginalPurge(lock.check);}catch{await lock.check();console.warn("[ZOE-ORIGINAL-MULTIPART] completed original purge deferred; used storage retained");}
 const rows=await prisma.buildMediaMultipartUpload.findMany({where:{OR:[{phase:{in:["completing","verified","canceling"]}},{phase:"starting",updatedAt:{lt:new Date(Date.now()-120_000)}}],asset:{origin:"uploaded",visibility:"private",state:"pending"}},orderBy:[{updatedAt:"asc"},{assetId:"asc"}],take:1,select:{assetId:true,phase:true,updatedAt:true,asset:{select:{ownerId:true,buildProjectId:true}}}});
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
   if(row.phase==="canceling"){
    const journal=createPrismaOriginalMultipartJournal();
    const s=await journal.withLocked(scope,row.assetId,async tx=>tx.session);
    await confirmOriginalMultipartCancellation(s,{...createZoeBuildOriginalMultipartStore(),...createZoeBuildNativeReclamationStore()},lock.check);
    await lock.check();
    await settleCanceledOriginalMultipart(scope,s);continue;
   }
   if(row.phase==="completing")await createOwnedOriginalMultipartService().complete(scope,row.assetId,lock.check);
   await promoteOwnedBoundedOriginalMultipart(scope,row.assetId,lock.check);
  }catch(error){
   // A lost worker session is not file-format rejection.
   await lock.check();
   if(row.phase!=="canceling"&&deterministicRejection(error)){
    await createPrismaOriginalMultipartJournal().withLocked(scope,row.assetId,async tx=>{
     if(["completing","verified"].includes(tx.session.phase))await tx.setPhase("rejected",tx.session.uploadId);
    }).catch(()=>{});
   }
   console.warn("[ZOE-ORIGINAL-MULTIPART] work deferred or rejected; storage reservation retained");
  }
 }
 }finally{await lock.close();}
}
