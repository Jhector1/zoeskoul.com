import "server-only";
import {createHash} from "node:crypto";
import {ZOEBUILD_TIMING} from "@zoeskoul/build-executor-contracts";
import {buildMediaOptimizationProfile,ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";
import {MediaHttpError} from "./privateMediaTransport";
import {renderCanonicalRasterVariant} from "./canonicalRasterVariant";

export const EDITOR_THUMBNAIL_PROFILE="image-thumb-v1" as const;
export function isEditorThumbnailMime(mimeType:string):boolean{return ["image/png","image/jpeg","image/webp","image/avif"].includes(mimeType);}
const limits=ZOEBUILD_MEDIA_LIMITS;
const cache=new Map<string,Buffer>();
const pending=new Map<string,Promise<Buffer>>();
const failures=new Map<string,{attempt:number;until:number}>();
let cacheBytes=0;
let tail:Promise<unknown>=Promise.resolve();

/** Scope and exact digest must come from authorized server metadata. No R2
 * writes or billing; existing verified derivatives may be reused. Cached bytes are bounded
 * and disposable. Authorization is repeated before every cache lookup. */
export async function readEditorMediaThumbnail(input:Readonly<{
  ownerId:string;buildProjectId:string;sha256:string;mimeType:string;byteLength:number;
  readVerified:()=>Promise<Uint8Array>;
  /** An already-authorized, checksum-verified canonical persistent derivative. */
  readExisting?:()=>Promise<Uint8Array|null>;
}>):Promise<Buffer>{
  if(!isEditorThumbnailMime(input.mimeType)||!Number.isSafeInteger(input.byteLength)||input.byteLength<1||
    !/^([a-f0-9]{64})$/.test(input.sha256))throw new MediaHttpError(404,"BUILD_MEDIA_THUMBNAIL_UNAVAILABLE");
  const key=JSON.stringify([input.ownerId,input.buildProjectId,input.sha256,input.mimeType,input.byteLength,EDITOR_THUMBNAIL_PROFILE]);
  const cached=cache.get(key);
  if(cached){cache.delete(key);cache.set(key,cached);return cached;}
  const existing=pending.get(key);if(existing)return existing;
  const failure=failures.get(key);
  if(failure&&Date.now()<failure.until)throw new MediaHttpError(503,"BUILD_MEDIA_THUMBNAIL_BUSY");
  if(pending.size>=limits.thumbnailPendingJobs)throw new MediaHttpError(503,"BUILD_MEDIA_THUMBNAIL_BUSY");
  const profile=buildMediaOptimizationProfile(EDITOR_THUMBNAIL_PROFILE);
  if(!("maxEdge" in profile))throw Error("INVALID_THUMBNAIL_PROFILE");
  const job=tail.then(async()=>{
    let result:Buffer|undefined;
    if(input.readExisting){
      const cached=await input.readExisting();
      if(cached&&cached.byteLength>0&&cached.byteLength<=limits.thumbnailOutputBytes)result=Buffer.from(cached);
    }
    if(!result){
      if(input.byteLength>limits.optimizationBytes)throw new MediaHttpError(404,"BUILD_MEDIA_THUMBNAIL_UNAVAILABLE");
      const memoryReady=()=>process.env.NODE_ENV!=="production"||
        (typeof process.availableMemory==="function"&&process.availableMemory()>=limits.thumbnailMinAvailableMemory);
      if(!memoryReady())throw new MediaHttpError(503,"BUILD_MEDIA_THUMBNAIL_BUSY");
      const bytes=await input.readVerified();
      if(bytes.byteLength!==input.byteLength||createHash("sha256").update(bytes).digest("hex")!==input.sha256||!memoryReady())throw new MediaHttpError(503,"BUILD_MEDIA_THUMBNAIL_UNAVAILABLE");
      try{result=await renderCanonicalRasterVariant({bytes,mimeType:input.mimeType,maxPixels:limits.rasterProcessingPixels,width:profile.maxEdge,height:profile.maxEdge,quality:profile.quality});}
      catch{throw new MediaHttpError(404,"BUILD_MEDIA_THUMBNAIL_UNAVAILABLE");}
    }
    if(!result.length||result.length>limits.thumbnailOutputBytes)throw new MediaHttpError(404,"BUILD_MEDIA_THUMBNAIL_UNAVAILABLE");
    while(cache.size&&(cache.size>=limits.thumbnailCacheEntries||cacheBytes+result.length>limits.thumbnailCacheBytes)){
      const first=cache.keys().next().value!;cacheBytes-=cache.get(first)!.length;cache.delete(first);
    }
    cache.set(key,result);cacheBytes+=result.length;
    return result;
  });
  pending.set(key,job);tail=job.catch(()=>undefined);
  try{
    const bytes=await job;failures.delete(key);return bytes;
  }catch(error){
    const attempt=(failure?.attempt??0)+1;
    const delay=ZOEBUILD_TIMING.thumbnail.retryDelaysMs[attempt-1]??ZOEBUILD_TIMING.recovery.maintenancePollMs*60;
    if(failures.size>=limits.thumbnailCacheEntries)failures.delete(failures.keys().next().value!);
    failures.set(key,{attempt,until:Date.now()+delay});
    const code=error instanceof Error&&"code" in error&&typeof error.code==="string"&&/^BUILD_MEDIA_[A-Z_]{1,64}$/.test(error.code)?error.code:"UNAVAILABLE";
    console.warn("[ZOE-THUMBNAIL-DIAG]",{stage:"editor",code,attempt,retryMs:delay});
    throw error;
  }finally{pending.delete(key);}
}
