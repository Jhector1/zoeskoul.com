import "server-only";
import { PROJECT_THUMBNAIL_MAX_BYTES, assertProjectThumbnailJpeg, ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
import {readThumbnail,writeThumbnail} from "@zoeskoul/storage-client/client";
import { createHash } from "node:crypto";
import { runnerPost } from "@zoeskoul/platform-server/server/runnerClient";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import { ReactPreviewRequestError } from "./reactPreviewServer";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { createZoeBuildPrivateR2ThumbnailStore } from "./cloudflareR2MediaServer";
import { loadCurrentBuildAccessSnapshot } from "./currentBuildAccess";
import {thumbnailKey} from "./projectThumbnailIdentity";
import {withOwnedThumbnailWrite} from "./projectThumbnailWrite";
export {thumbnailKey} from "./projectThumbnailIdentity";

type Scope=Readonly<{userId:string;buildProjectId:string;sourceVersion:number}>;
const MAX_BYTES=PROJECT_THUMBNAIL_MAX_BYTES;
const pending=new Map<string,Promise<void>>();
const reads=new Map<string,Promise<Uint8Array|null>>();
function remoteMode(){return process.env.ZOESTORAGE_INTERNAL_URL!==undefined;}
function remoteScope(scope:Scope,sourceVersion=scope.sourceVersion){return {ownerId:scope.userId,buildProjectId:scope.buildProjectId,currentVersion:scope.sourceVersion,sourceVersion};}
function readOnce(scope:Scope,version:number,store?:ReturnType<typeof createZoeBuildPrivateR2ThumbnailStore>){
  const objectKey=thumbnailKey({...scope,sourceVersion:version});
  const key=objectKey+":"+scope.sourceVersion;

  const existing=reads.get(key);if(existing)return existing;
  const job=(store?store.read(objectKey):readThumbnail(remoteScope(scope,version))).finally(()=>reads.delete(key));
  reads.set(key,job);return job;
}
export function projectThumbnailEnabled(){return process.env.ZOEBUILD_PROJECT_THUMBNAILS_ENABLED==="true";}
async function authorize(req:Request,buildProjectId:string,sourceVersion:number):Promise<Scope>{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)throw new ReactPreviewRequestError("BUILD_AUTH_REQUIRED","Unauthorized.",401);
  // Same owner and archive predicates as the project list; no workspace or media hydration.
  const project=await prisma.buildProject.findFirst({where:{id:buildProjectId,status:{not:"archived"},stackId:"tanstack-start-v1",codeProject:{ownerId:access.userId,archivedAt:null}},select:{codeProject:{select:{currentVersion:true}}}});
  if(!project)throw new ReactPreviewRequestError("BUILD_PROJECT_NOT_FOUND","Project not found.",404);
  if(project.codeProject.currentVersion!==sourceVersion)throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Saved source has changed.",409);
  return {userId:access.userId,buildProjectId,sourceVersion};
}
export async function readProjectThumbnail(req:Request,buildProjectId:string,sourceVersion:number){
  const scope=await authorize(req,buildProjectId,sourceVersion);
  const bytes=await readOnce(scope,sourceVersion,remoteMode()?undefined:createZoeBuildPrivateR2ThumbnailStore());
  const after=await authorize(req,buildProjectId,sourceVersion);
  if(after.userId!==scope.userId)throw new Error("Thumbnail unavailable.");
  return bytes?assertProjectThumbnailJpeg(bytes):null;
}
/** Dashboard-only fallback: check the current saved revision and at most three older ones.
 * Never authorize an old version directly; recheck the current owner/revision before returning.
 */
export async function readProjectThumbnailDisplay(req:Request,buildProjectId:string,sourceVersion:number){
  const scope=await authorize(req,buildProjectId,sourceVersion);
  const store=remoteMode()?undefined:createZoeBuildPrivateR2ThumbnailStore();
  for(let version=sourceVersion;version>=Math.max(1,sourceVersion-3);version--){
    const bytes=await readOnce(scope,version,store);
    if(!bytes)continue;
    // A corrupt cached JPEG is not a valid display receipt. Continue the
    // bounded historical lookup, without suppressing store or ownership errors.
    let validated:Uint8Array;
    try{validated=assertProjectThumbnailJpeg(bytes);}catch{continue;}
    const after=await authorize(req,buildProjectId,sourceVersion);
    if(after.userId!==scope.userId)throw new Error("Thumbnail unavailable.");
    return {bytes:validated,version,capturing:pending.has(thumbnailKey(scope))};
  }
  const after=await authorize(req,buildProjectId,sourceVersion);
  if(after.userId!==scope.userId)throw new Error("Thumbnail unavailable.");
  return {bytes:null,version:null,capturing:pending.has(thumbnailKey(scope))};
}
/** Automatic capture is immutable; explicit refresh replaces only a validated current-revision JPEG. */
export async function captureProjectThumbnail(req:Request,buildProjectId:string,previewId:string,sourceVersion:number,refresh=false,requestId?:string){
  let stage="authorize";
  const started=performance.now();
  const webDeadline=started+timing.thumbnail.webRequestMs;
  const signal=AbortSignal.any([req.signal,AbortSignal.timeout(timing.thumbnail.webRequestMs)]);
  const assertLive=()=>{
    if(req.signal.aborted)throw new ReactPreviewRequestError("BUILD_THUMBNAIL_CANCELLED","Thumbnail capture cancelled.",408);
    if(signal.aborted||performance.now()>=webDeadline)throw new ReactPreviewRequestError("BUILD_THUMBNAIL_DEADLINE","Thumbnail capture deadline exceeded.",504);
  };
  try {
    stage="authorize";
    assertLive();
    const scope=await authorize(req,buildProjectId,sourceVersion);
    assertLive();
    const key=thumbnailKey(scope);
    stage="single-flight";
    const prior=pending.get(key);
    if(prior&&!refresh){
      await prior;
      assertLive();
      if((await authorize(req,buildProjectId,sourceVersion)).userId!==scope.userId)throw Error("Thumbnail unavailable.");
      return;
    }
    if(pending.size>0)throw new ReactPreviewRequestError("BUILD_THUMBNAIL_BUSY","Thumbnail capture busy.",503);
    const job=(async()=>{
      stage="r2-config";
      const store=remoteMode()?undefined:createZoeBuildPrivateR2ThumbnailStore();
      stage="r2-read";
      const existing=await readOnce(scope,sourceVersion,store);
      assertLive();
      if(existing&&!refresh){
        stage="cache-validation";assertProjectThumbnailJpeg(existing);
        const after=await authorize(req,buildProjectId,sourceVersion);
        assertLive();
        if(after.userId!==scope.userId)throw new Error("Thumbnail unavailable.");
        return;
      }
      stage="actor-key";
      const actorKey=await requireRunnerActorKey(scope.userId);
      stage="runner-capture";
      assertLive();
      // Time already spent in authorization and R2 cannot be granted again to Runner.
      const remaining=Math.floor(Math.min(timing.thumbnail.runnerRequestMs,webDeadline-performance.now()-timing.thumbnail.webFinalizeGraceMs));
      if(remaining<=0)throw new ReactPreviewRequestError("BUILD_THUMBNAIL_DEADLINE","Thumbnail capture deadline exceeded.",504);
      const runnerSignal=AbortSignal.any([signal,AbortSignal.timeout(remaining)]);
      const result=await runnerPost<{ok:true;sourceVersion:number;bodyBase64:string}>(
        `/build/previews/${encodeURIComponent(previewId)}/thumbnail`,actorKey,{buildProjectId,sourceVersion},{signal:runnerSignal,...(requestId?{requestId}:{})}).catch(error=>{
          assertLive();
          if(runnerSignal.aborted)throw new ReactPreviewRequestError("BUILD_THUMBNAIL_DEADLINE","Thumbnail capture deadline exceeded.",504);
          throw error;
        });
      assertLive();
      if(runnerSignal.aborted)throw new ReactPreviewRequestError("BUILD_THUMBNAIL_DEADLINE","Thumbnail capture deadline exceeded.",504);
      stage="jpeg-validation";
      if(result?.ok!==true||result.sourceVersion!==sourceVersion||typeof result.bodyBase64!=="string"||result.bodyBase64.length>Math.ceil(MAX_BYTES/3)*4)throw new Error("Invalid capture.");
      const bytes=Buffer.from(result.bodyBase64,"base64");
      if(bytes.toString("base64")!==result.bodyBase64)throw new Error("Invalid capture.");
      assertProjectThumbnailJpeg(bytes);
      stage="revision-recheck";
      const after=await authorize(req,buildProjectId,sourceVersion);
      if(after.userId!==scope.userId)throw new Error("Thumbnail unavailable.");
      assertLive();
      stage="r2-write";
      const upload={key,bytes,mimeType:"image/jpeg",sha256:createHash("sha256").update(bytes).digest("hex")};
      await withOwnedThumbnailWrite(prisma,scope,upload.sha256,async(operationId)=>{
        if(refresh&&store){await store.replace(upload);return;}
        const outcome=store?await store.putIfAbsent(upload):await writeThumbnail({...remoteScope(scope),operationId,replace:refresh,sha256:upload.sha256,byteLength:bytes.length},bytes,signal);
        if(outcome==="already-exists"){
          stage="r2-winner-read";
          const winner=store?await store.read(key):await readThumbnail(remoteScope(scope),signal);
          if(!winner)throw new Error("Thumbnail unavailable.");
          assertProjectThumbnailJpeg(winner);
        }
      },undefined,refresh);
    })();
    pending.set(key,job);
    try{await job;}finally{pending.delete(key);}
  } catch (error) {
    // Report fixed stage names even when configuration, authorization or cache reads fail.
    // No source, URLs, owner identity or raw exception messages are logged.
    {
      const e=error && typeof error === "object" ? error as {code?:unknown;status?:unknown;message?:unknown} : {};
      const allowed=new Set([
        "ENOENT","EACCES","ELOOP","EPERM","THUMBNAIL_UNAVAILABLE",
        "BUILD_MEDIA_R2_SECRET_FILE_UNSAFE","BUILD_MEDIA_R2_SECRET_FILE_INVALID",
        "BUILD_MEDIA_R2_CONFIG_INVALID","BUILD_MEDIA_R2_KEY_INVALID","BUILD_MEDIA_R2_TIMEOUT_INVALID",
        "BUILD_MEDIA_R2_CLOCK_INVALID","BUILD_MEDIA_R2_NETWORK_UNAVAILABLE","BUILD_MEDIA_R2_UPLOAD_INVALID",
        "BUILD_MEDIA_R2_UPLOAD_DIGEST_MISMATCH","BUILD_MEDIA_R2_WRITE_FAILED","BUILD_MEDIA_R2_READ_FAILED",
        "BUILD_MEDIA_R2_READ_TOO_LARGE","BUILD_MEDIA_R2_READ_EMPTY","BUILD_THUMBNAIL_BUSY",
        "BUILD_THUMBNAIL_WRITE_DENIED","BUILD_THUMBNAIL_WRITE_UNCERTAIN","BUILDER_SESSION_AUTHORITY_UNAVAILABLE",
        "BUILD_AUTH_REQUIRED","BUILD_PROJECT_NOT_FOUND","BUILD_PREVIEW_SOURCE_CONFLICT","BUILD_THUMBNAIL_DEADLINE","BUILD_THUMBNAIL_CANCELLED",
      ]);
      const code=typeof e.code==="string"&&allowed.has(e.code)?e.code:
        typeof e.message==="string"&&allowed.has(e.message)?e.message:"UNCLASSIFIED";
      const status=typeof e.status==="number"&&Number.isInteger(e.status)&&e.status>=100&&e.status<=599?e.status:null;
      console.warn("[ZOE-THUMBNAIL-DIAG]",JSON.stringify({requestId:requestId??null,stage,code,status,elapsedMs:Math.round(performance.now()-started)}));
    }
    throw error;
  }
}
