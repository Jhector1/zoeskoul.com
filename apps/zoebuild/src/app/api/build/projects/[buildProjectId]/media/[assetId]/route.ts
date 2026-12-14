/** AI4B4A: authenticated, integrity-checked private media bytes. No signed/public URLs. */
import {readPrivateBuildMedia} from "@zoeskoul/build-application";
import {readOwnedFileOrganization} from "@/lib/build/projectFileOrganization";
import {isProjectAssetNameForMime,projectAssetDefaultName} from "@/lib/build/projectFileOrganizationContract";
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
    let downloadName:string|undefined;
    if(new URL(req.url).searchParams.get("download")==="1"){
      const [row]=await readOwnedFileOrganization(scope,[image.asset.id]);
      if(!row)return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
      downloadName=isProjectAssetNameForMime(row.displayName,image.asset.mimeType)?row.displayName:projectAssetDefaultName(image.asset);
    }
    return privateMediaBytesResponse(req,{bytes:image.bytes,mimeType:image.asset.mimeType,filenameStem:image.asset.id,requestId,originalFileName:image.asset.kind==="file"?image.asset.originalFileName:undefined,...(downloadName?{downloadName}:{})});
  } catch(error){return handleMediaError(requestId,error);}
}

export const GET=read;
export const HEAD=read;
