import {variantKey} from "./storageKeys";
import { ZOEBUILD_MEDIA_LIMITS } from "./zoebuildResourcePolicy";
import {BuildMediaContractError,parseBuildMediaAsset,type BuildMediaAsset,type BuildMediaProjectScope} from "./mediaGeneration";

/** Stable profile IDs are part of the variant identity. Change ID when settings change. */
const profiles = {
  "image-thumb-v1": {sourceKind:"image",mimeType:"image/webp",maxEdge:320,quality:78},
  "image-card-v1": {sourceKind:"image",mimeType:"image/webp",maxEdge:800,quality:82},
  "image-hero-v1": {sourceKind:"image",mimeType:"image/webp",maxEdge:1600,quality:82},
  "video-desktop-v1": {sourceKind:"video",mimeType:"video/mp4",shortEdge:720,audio:true},
  "video-mobile-v1": {sourceKind:"video",mimeType:"video/mp4",shortEdge:480,audio:true},
  "video-background-mobile-v1": {sourceKind:"video",mimeType:"video/mp4",shortEdge:480,audio:false},
  "video-poster-v1": {sourceKind:"video",mimeType:"image/jpeg",shortEdge:480},
} as const;
export type BuildMediaOptimizationProfileId=keyof typeof profiles;
export type BuildMediaOptimizationProfile=(typeof profiles)[BuildMediaOptimizationProfileId];
export const BUILD_MEDIA_OPTIMIZATION_MAX_BYTES=ZOEBUILD_MEDIA_LIMITS.optimizationBytes;
/** A local derivative processing envelope, not an original storage quota.
 * Ordinary browser/agent original reads still enforce their smaller raster envelope. */
export const LOCAL_ORIGINAL_VARIANT_MAX_PIXELS=ZOEBUILD_MEDIA_LIMITS.localVariantPixels;
export function isLocalOriginalVariantSource(source:Pick<BuildMediaAsset,"kind"|"origin"|"mimeType"|"byteLength"|"width"|"height">):boolean {
  const {width,height}=source;
  return source.kind==="image"&&source.origin==="uploaded"&&["image/png","image/jpeg","image/webp"].includes(source.mimeType)&&
    Number.isSafeInteger(source.byteLength)&&source.byteLength>0&&source.byteLength<=BUILD_MEDIA_OPTIMIZATION_MAX_BYTES&&
    width!==null&&height!==null&&Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&width>0&&height>0&&width<=ZOEBUILD_MEDIA_LIMITS.imageDimension&&height<=ZOEBUILD_MEDIA_LIMITS.imageDimension&&width*height<=LOCAL_ORIGINAL_VARIANT_MAX_PIXELS;
}
export const BUILD_MEDIA_OPTIMIZATION_MAX_VIDEO_MS=ZOEBUILD_MEDIA_LIMITS.optimizationVideoMs;
export function buildMediaOptimizationProfile(id:unknown):BuildMediaOptimizationProfile {
  if(typeof id!=="string"||!Object.hasOwn(profiles,id))throw new BuildMediaContractError("BUILD_MEDIA_OPTIMIZATION_PROFILE_INVALID");
  return Object.freeze({...profiles[id as BuildMediaOptimizationProfileId]});
}
export type BuildMediaOptimizationPlan=Readonly<{
  source:BuildMediaAsset;profileId:BuildMediaOptimizationProfileId;
  profile:BuildMediaOptimizationProfile;width:number;height:number;
  /** Identity is tenant-local; never a public URL or authorization grant. */
  variantIdentity:string;
}>;
/** Caller must obtain the source through the existing authorized catalog. */
export function planBuildMediaOptimization(value:unknown,scope:BuildMediaProjectScope,id:unknown):BuildMediaOptimizationPlan {
  const source=parseBuildMediaAsset(value,scope);
  const profile=buildMediaOptimizationProfile(id);
  if(source.visibility!=="private"||source.kind!==profile.sourceKind||source.width===null||source.height===null||
    source.byteLength>BUILD_MEDIA_OPTIMIZATION_MAX_BYTES||
    (source.kind==="video"&&(source.mimeType!=="video/mp4"||source.durationMs===null||source.durationMs>BUILD_MEDIA_OPTIMIZATION_MAX_VIDEO_MS)))
    throw new BuildMediaContractError("BUILD_MEDIA_OPTIMIZATION_SOURCE_INVALID");
  const {width:w,height:h}=source;
  const scale=Math.min(1,"maxEdge" in profile?profile.maxEdge/Math.max(w,h):Math.min(profile.shortEdge/Math.min(w,h),profile.shortEdge*16/9/Math.max(w,h)));
  // H.264 encoders require even dimensions. Never enlarge either dimension.
  const dimension=(n:number)=>profile.mimeType==="video/mp4"?Math.floor(n*scale/2)*2:Math.max(1,Math.round(n*scale));
  const width=dimension(w),height=dimension(h);
  if(width<1||height<1)throw new BuildMediaContractError("BUILD_MEDIA_OPTIMIZATION_DIMENSIONS_INVALID");
  const profileId=id as BuildMediaOptimizationProfileId;
  return {source,profileId,profile,width,height,
    variantIdentity:variantKey(source.scope.ownerId,source.scope.buildProjectId,source.id,source.sha256,profileId)};
}
