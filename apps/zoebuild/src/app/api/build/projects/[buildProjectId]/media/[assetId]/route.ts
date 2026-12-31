/** AI4B4A: authenticated, integrity-checked private media bytes. No signed/public URLs. */
import {readPrivateBuildMedia,buildMediaObjectKey,isBuildMediaRasterProcessingEligible} from "@zoeskoul/build-application";
import {readOwnedFileOrganization} from "@/lib/build/projectFileOrganization";
import {isProjectAssetNameForMime,projectAssetDefaultName} from "@/lib/build/projectFileOrganizationContract";
import {readOwnedMultipartResponse} from "@/lib/build/ownedMultipartDelivery";
import {privateMediaBytesResponse} from "@/lib/build/privateMediaTransport";
import {verifiedSourceMediaResponse} from "@/lib/build/verifiedSourceMediaStream";
import {supportsSourceMediaDelivery} from "@/lib/build/sourceMediaDelivery";
import {createZoeBuildManagedBinaryChunkReader} from "@/lib/build/cloudflareR2MediaServer";
import {createZoeBuildCatalogReadStore} from "@/lib/build/catalogReadStore";
import {handleMediaError,mediaJson,requirePrivateMediaProject,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";

export const runtime="nodejs";
export const dynamic="force-dynamic";
async function read(req:Request,ctx:{params:Promise<{buildProjectId:string;assetId:string}>}) {
  const requestId=crypto.randomUUID();
  try {
    const {buildProjectId,assetId}=await ctx.params;
    const {scope,bound,userId}=await requirePrivateMediaProject(req,buildProjectId);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    // The owner-scoped catalog establishes the immutable asset first. Legacy
    // bounded objects still use the existing full-SHA read path; journaled
    // originals stream verified parts without account-sized allocations.
    buildMediaObjectKey(scope,assetId,"0".repeat(64));
    const asset=await bound.catalog.find(scope,assetId);
    if(!asset||asset.visibility!=="private")return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
    let downloadName:string|undefined;
    const originalOnly=!asset.managedOriginal&&asset.origin==="uploaded"&&asset.kind==="image"&&!isBuildMediaRasterProcessingEligible(asset.width,asset.height);
    if(originalOnly&&new URL(req.url).searchParams.get("download")!=="1")return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_ORIGINAL_PROCESSING_REQUIRED"},409);
    if(new URL(req.url).searchParams.get("download")==="1"){
      const [row]=await readOwnedFileOrganization(scope,[asset.id]);
      if(!row)return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
      downloadName=isProjectAssetNameForMime(row.displayName,asset.mimeType)?row.displayName:projectAssetDefaultName(asset);
    }
    const metadata={mimeType:asset.mimeType,filenameStem:asset.id,requestId,originalFileName:asset.kind==="file"?asset.originalFileName:undefined,...(downloadName?{downloadName}:{})};
    if(asset.managedOriginal){
      const name=downloadName??projectAssetDefaultName(asset);
      const shape=supportsSourceMediaDelivery(name,asset.mimeType)
        ?{filenameStem:asset.id,requestId,mimeType:asset.mimeType,sourceFile:{name,download:!!downloadName}}:metadata;
      return verifiedSourceMediaResponse(req,{...shape,byteLength:asset.byteLength},scope,
        {...scope,assetId:asset.id,sha256:asset.sha256,byteLength:asset.byteLength,mimeType:asset.mimeType,objectKey:asset.objectKey},
        (key,signal)=>createZoeBuildManagedBinaryChunkReader().readChunks(key,signal));
    }
    const streamed=asset.origin==="uploaded"?await readOwnedMultipartResponse(req,asset,metadata):null;
    if(streamed)return streamed;
    const image=await readPrivateBuildMedia({actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildCatalogReadStore(scope)});
    if(!image)return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
    return privateMediaBytesResponse(req,{...metadata,bytes:image.bytes});
  } catch(error){return handleMediaError(requestId,error);}
}

export const GET=read;
export const HEAD=read;
