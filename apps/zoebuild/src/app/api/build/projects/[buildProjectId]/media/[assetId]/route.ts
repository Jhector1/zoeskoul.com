/** AI4B4A: authenticated, integrity-checked private media bytes. No signed/public URLs. */
import {readPrivateBuildMedia} from "@zoeskoul/build-application";
import {privateMediaBytesResponse} from "@/lib/build/privateMediaTransport";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import {handleMediaError,mediaJson,requirePrivateMediaProject,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";

export const runtime="nodejs";
export const dynamic="force-dynamic";
async function read(req:Request,ctx:{params:Promise<{buildProjectId:string;assetId:string}>}) {
  const requestId=crypto.randomUUID();
  try {
    const {buildProjectId,assetId}=await ctx.params;
    const {scope,bound,userId}=await requirePrivateMediaProject(req,buildProjectId);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const image=await readPrivateBuildMedia({
      actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,
      assetId,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),
    });
    if(!image)return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
    return privateMediaBytesResponse(req,{bytes:image.bytes,mimeType:image.asset.mimeType,filenameStem:image.asset.id,requestId});
  } catch(error){return handleMediaError(requestId,error);}
}

export const GET=read;
export const HEAD=read;
