/** Owner-authorized cache-only variant delivery. Never transforms or publishes media. */
import {readPrivateBuildMediaVariant,buildMediaOptimizationProfile,BuildMediaStorageError,type BuildMediaOptimizationProfileId} from "@zoeskoul/build-application";
import {privateMediaBytesResponse} from "@/lib/build/privateMediaTransport";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "@/lib/build/cloudflareR2MediaServer";
import {createPrismaBuildMediaVariantCatalog} from "@/lib/build/prismaBuildMediaVariantCatalog";
import {handleMediaError,mediaJson,requirePrivateMediaProject,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";

export const runtime="nodejs";
export const dynamic="force-dynamic";
async function read(req:Request,ctx:{params:Promise<{buildProjectId:string;assetId:string;profileId:string}>}) {
  const requestId=crypto.randomUUID();
  try {
    const {buildProjectId,assetId,profileId}=await ctx.params;
    const {scope,bound,userId}=await requirePrivateMediaProject(req,buildProjectId);
    if(!/^[A-Za-z0-9_-]{10,128}$/.test(assetId))return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
    buildMediaOptimizationProfile(profileId);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const result=await readPrivateBuildMediaVariant({actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildPrivateR2VariantStore(),profileId:profileId as BuildMediaOptimizationProfileId});
    if(!result)return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
    return privateMediaBytesResponse(req,{bytes:result.bytes,mimeType:result.variant.mimeType,filenameStem:`${assetId}-${profileId}`,requestId});
  } catch(error){
    if(error instanceof BuildMediaStorageError&&error.code==="BUILD_MEDIA_VARIANT_SOURCE_MISSING")return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
    return handleMediaError(requestId,error);
  }
}
export const GET=read;
export const HEAD=read;
