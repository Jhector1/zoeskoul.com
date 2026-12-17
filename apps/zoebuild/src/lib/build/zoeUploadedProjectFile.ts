import "server-only";
import {assertPrivateProjectFile,ingestPrivateBuildProjectFile,ingestPrivateBuildMediaImage,ingestPrivateBuildMediaVideo,projectFileMimeForName} from "@zoeskoul/build-application";
import {createZoeBuildPrivateR2ObjectStore} from "./cloudflareR2MediaServer";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {reserveUploadedProjectAsset,settleUploadedProjectAsset,uploadedImageInspector,uploadedImageId} from "./zoeUploadedImage";
import {projectUploadAssetId} from "./projectUploadIdentity";
import {isProjectFolderId,isProjectAssetNameForMime} from "./projectFileOrganizationContract";
import {inspectPrivateMp4} from "./privateMp4Inspector";
import {MediaHttpError} from "./privateMediaTransport";

type UploadScope={userId:string;buildProjectId:string;bytes:Uint8Array;folderId?:string};
type IngestionPorts=Pick<Parameters<typeof ingestPrivateBuildProjectFile>[0],"actorUserId"|"buildProjectId"|"ownership"|"assetId"|"bytes"|"store"|"catalog">;

/** The sole storage admission / immutable write / settlement orchestration.
 * Format-specific decoding must finish before entering it. */
async function retainOwnedUpload(input:UploadScope,assetId:string,kind:"image"|"file"|"video",ingest:(ports:IngestionPorts)=>ReturnType<typeof ingestPrivateBuildProjectFile>,displayName?:string){
  const {userId,buildProjectId,bytes,folderId}=input;
  if(folderId!==undefined&&!isProjectFolderId(folderId))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
  const bound=folderId||displayName!==undefined?createPrismaBuildMediaCatalog("image",undefined,{...(folderId?{initialFolderId:folderId}:{}),...(displayName!==undefined?{initialDisplayName:displayName}:{})}):createPrismaBuildMediaCatalog();
  if(await bound.ownership.getActiveProjectOwnerId(buildProjectId)!==userId)throw new MediaHttpError(404,"BUILD_MEDIA_NOT_FOUND");
  const store=createZoeBuildPrivateR2ObjectStore();
  await reserveUploadedProjectAsset(userId,assetId,bytes.length);
  const asset=await ingest({actorUserId:userId,buildProjectId,ownership:bound.ownership,assetId,bytes,store,catalog:bound.catalog});
  await settleUploadedProjectAsset(userId,buildProjectId,assetId,asset.sha256,asset.byteLength,kind);
  return asset;
}

/** Called only with authenticated, owner-derived scope by the HTTP/agent boundary. */
export async function uploadOwnedProjectFile(input:UploadScope&{originalFileName:string;mimeType:string}){
  const {userId,buildProjectId,originalFileName,mimeType,folderId}=input;
  const bytes=Uint8Array.from(input.bytes);
  if(projectFileMimeForName(originalFileName)!==mimeType)throw new MediaHttpError(415,"BUILD_MEDIA_UPLOAD_TYPE_UNSUPPORTED");
  assertPrivateProjectFile(bytes,originalFileName,mimeType);
  const assetId=projectUploadAssetId(folderId?["zoe-file-upload-folder-v1",userId,buildProjectId,folderId,originalFileName,mimeType]:["zoe-file-upload-v1",userId,buildProjectId,originalFileName,mimeType],bytes);
  return retainOwnedUpload({...input,bytes},assetId,"file",ports=>ingestPrivateBuildProjectFile({...ports,originalFileName,mimeType}));
}
export async function uploadOwnedProjectImage(input:UploadScope&{mimeType:string;originalFileName?:string}){
  const {userId,buildProjectId,mimeType,folderId,originalFileName}=input;
  const bytes=Uint8Array.from(input.bytes);
  if(originalFileName!==undefined&&!isProjectAssetNameForMime(originalFileName,mimeType))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
  let destination:Readonly<{folderId:string;name:string}>|undefined;
  if(folderId!==undefined){
    if(!isProjectFolderId(folderId)||!isProjectAssetNameForMime(originalFileName,mimeType))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
    destination={folderId,name:originalFileName};
  }
  const inspector=uploadedImageInspector(mimeType);
  const decoded=await inspector.inspect(bytes);
  const assetId=uploadedImageId(userId,buildProjectId,bytes,destination);
  return retainOwnedUpload({...input,bytes},assetId,"image",ports=>ingestPrivateBuildMediaImage({...ports,origin:"uploaded",providerId:null,modelId:null,altText:null,inspector:{inspect:async()=>decoded}}),originalFileName);
}

/** Owner uploaded MP4, never a generated provider job. Structural verification precedes reservation. */
export async function uploadOwnedProjectVideo(input:UploadScope&{originalFileName:string;mimeType:string}){
  const {userId,buildProjectId,originalFileName,mimeType,folderId}=input;
  const bytes=Uint8Array.from(input.bytes);
  if(mimeType!=="video/mp4"||!isProjectAssetNameForMime(originalFileName,mimeType))throw new MediaHttpError(415,"BUILD_MEDIA_UPLOAD_TYPE_UNSUPPORTED");
  const decoded=inspectPrivateMp4(bytes,"uploaded");
  const assetId=projectUploadAssetId(["zoe-video-upload-v1",userId,buildProjectId,folderId??"",originalFileName,mimeType],bytes);
  return retainOwnedUpload({...input,bytes},assetId,"video",ports=>ingestPrivateBuildMediaVideo({...ports,origin:"uploaded",providerId:null,modelId:null,originalFileName,inspector:{inspect:async()=>decoded}}));
}
