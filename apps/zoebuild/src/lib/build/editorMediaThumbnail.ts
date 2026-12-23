import "server-only";
import {buildMediaOptimizationProfile,ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";
import {MediaHttpError} from "./privateMediaTransport";
import {renderCanonicalRasterVariant} from "./canonicalRasterVariant";

export const EDITOR_THUMBNAIL_PROFILE="image-thumb-v1" as const;
export function isEditorThumbnailMime(mimeType:string):boolean{return ["image/png","image/jpeg","image/webp","image/avif"].includes(mimeType);}
const limits=ZOEBUILD_MEDIA_LIMITS;
const cache=new Map<string,Buffer>();
const pending=new Map<string,Promise<Buffer>>();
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
      if(bytes.byteLength!==input.byteLength||!memoryReady())throw new MediaHttpError(503,"BUILD_MEDIA_THUMBNAIL_UNAVAILABLE");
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
  try{return await job;}finally{pending.delete(key);}
}
