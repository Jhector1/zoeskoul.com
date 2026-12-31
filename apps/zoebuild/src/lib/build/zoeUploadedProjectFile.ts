import "server-only";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {isZoeBuildMediaByteLengthAllowed,buildMediaObjectKey,readPrivateBuildMedia,assertPrivateProjectFile,ingestPrivateBuildProjectFile,ingestPrivateBuildMediaImage,ingestPrivateBuildMediaVideo,projectFileMimeForName} from "@zoeskoul/build-application";
import {createZoeBuildPrivateR2ObjectStore} from "./cloudflareR2MediaServer";
import {createZoeBuildCatalogReadStore} from "./catalogReadStore";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {reserveUploadedProjectAsset,settleUploadedProjectAsset,uploadedImageInspector,uploadedImageId} from "./zoeUploadedImage";
import {projectUploadAssetId} from "./projectUploadIdentity";
import {isProjectFolderId,isProjectAssetNameForMime} from "./projectFileOrganizationContract";
import {inspectPrivateMp4} from "./privateMp4Inspector";
import {MediaHttpError} from "./privateMediaTransport";
import {inspectWebsiteLibraryFile} from "./inspectWebsiteLibraryFile";
import {inspectPrivateProjectFile,isWebsiteLibraryFileMime} from "@zoeskoul/build-application";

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

/** Reject before copying or decoding input and before acquiring a storage hold.
 * The shared ingestion service independently enforces the same policy. */
function assertBufferedOwnedMedia(kind:"image"|"video",mimeType:string,bytes:Uint8Array){
  if(!(bytes instanceof Uint8Array)||!bytes.byteLength)throw new MediaHttpError(400,"BUILD_MEDIA_UPLOAD_EMPTY");
  if(!isZoeBuildMediaByteLengthAllowed({kind,origin:"uploaded",visibility:"private",mimeType,byteLength:bytes.byteLength},kind==="image"?"buffered-image":"buffered-video"))
    throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");
}

/** Called only with authenticated, owner-derived scope by the HTTP/agent boundary. */
export async function uploadOwnedProjectFile(input:UploadScope&{originalFileName:string;mimeType:string}){
  const {userId,buildProjectId,originalFileName,mimeType,folderId}=input;
  const bytes=Uint8Array.from(input.bytes);
  if(projectFileMimeForName(originalFileName)!==mimeType)throw new MediaHttpError(415,"BUILD_MEDIA_UPLOAD_TYPE_UNSUPPORTED");
  // Decode before reserving storage. The storage service independently binds
  // the verified result to the same immutable bytes and exact MIME.
  const native=isWebsiteLibraryFileMime(mimeType);
  if(native)await inspectPrivateProjectFile(bytes,originalFileName,mimeType,inspectWebsiteLibraryFile);
  else assertPrivateProjectFile(bytes,originalFileName,mimeType);
  const assetId=projectUploadAssetId(folderId?["zoe-file-upload-folder-v1",userId,buildProjectId,folderId,originalFileName,mimeType]:["zoe-file-upload-v1",userId,buildProjectId,originalFileName,mimeType],bytes);
  return retainOwnedUpload({...input,bytes},assetId,"file",ports=>ingestPrivateBuildProjectFile({...ports,originalFileName,mimeType,...(native?{inspector:async()=>({mimeType})}:{})}));
}
export async function uploadOwnedProjectImage(input:UploadScope&{mimeType:string;originalFileName?:string}){
  const {userId,buildProjectId,mimeType,folderId,originalFileName}=input;
  assertBufferedOwnedMedia("image",mimeType,input.bytes);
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
  if(mimeType!=="video/mp4"||!isProjectAssetNameForMime(originalFileName,mimeType))throw new MediaHttpError(415,"BUILD_MEDIA_UPLOAD_TYPE_UNSUPPORTED");
  assertBufferedOwnedMedia("video",mimeType,input.bytes);
  const bytes=Uint8Array.from(input.bytes);
  const decoded=inspectPrivateMp4(bytes,"uploaded");
  const assetId=projectUploadAssetId(["zoe-video-upload-v1",userId,buildProjectId,folderId??"",originalFileName,mimeType],bytes);
  return retainOwnedUpload({...input,bytes},assetId,"video",ports=>ingestPrivateBuildMediaVideo({...ports,origin:"uploaded",providerId:null,modelId:null,originalFileName,inspector:{inspect:async()=>decoded}}));
}

/** A locally rendered assistant artifact is a regular managed file, not a
 * provider image/video job. Use the durable task identity rather than model
 * content to avoid multiple assets when the same operation is resumed. */
export function generatedProjectFileId(input:{userId:string;buildProjectId:string;operationId:string}){
  return projectUploadAssetId(["zoe-generated-document-v1",input.userId,input.buildProjectId,input.operationId],new Uint8Array());
}
export async function recoverOwnedGeneratedProjectFile(input:{userId:string;buildProjectId:string;operationId:string;mimeType:string}){
  const assetId=generatedProjectFileId(input);
  const bound=createPrismaBuildMediaCatalog();
  const existing=await bound.catalog.find({ownerId:input.userId,buildProjectId:input.buildProjectId},assetId);
  if(!existing){
    // A PUT may have succeeded before the ready receipt committed. Recover
    // the exact journaled bytes only; never replace a pending immutable file.
    const {prisma}=await import("@zoeskoul/platform-server/prisma");
    const pending=await prisma.buildMediaAsset.findFirst({where:{id:assetId,ownerId:input.userId,buildProjectId:input.buildProjectId,kind:"file",origin:"uploaded",visibility:"private",state:"pending"},select:{sha256:true,objectKey:true,mimeType:true,originalFileName:true,byteLength:true}});
    if(!pending)return null;
    if(pending.mimeType!==input.mimeType||!pending.originalFileName||pending.objectKey!==buildMediaObjectKey({ownerId:input.userId,buildProjectId:input.buildProjectId},assetId,pending.sha256)||pending.byteLength>BigInt(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes))throw Error("BUILD_DOCUMENT_SCOPE_CONFLICT");
    const bytes=await createZoeBuildPrivateR2ObjectStore().read(pending.objectKey);
    if(!bytes||BigInt(bytes.byteLength)!==pending.byteLength||
      (await import("node:crypto")).createHash("sha256").update(bytes).digest("hex")!==pending.sha256)throw Error("BUILD_DOCUMENT_STORAGE_UNCONFIRMED");
    return retainOwnedGeneratedProjectFile({...input,bytes,originalFileName:pending.originalFileName});
  }
  if(existing.kind!=="file"||existing.mimeType!==input.mimeType||existing.origin!=="uploaded")throw Error("BUILD_DOCUMENT_SCOPE_CONFLICT");
  const stored=await readPrivateBuildMedia({actorUserId:input.userId,buildProjectId:input.buildProjectId,ownership:bound.ownership,catalog:bound.catalog,assetId,store:createZoeBuildCatalogReadStore({ownerId:input.userId,buildProjectId:input.buildProjectId})},"file");
  if(!stored||stored.asset.kind!=="file")throw Error("BUILD_DOCUMENT_STORAGE_UNCONFIRMED");
  await settleUploadedProjectAsset(input.userId,input.buildProjectId,assetId,stored.asset.sha256,stored.asset.byteLength,"file");
  return stored.asset;
}
export async function retainOwnedGeneratedProjectFile(input:UploadScope&{operationId:string;originalFileName:string;mimeType:string}){
  if(projectFileMimeForName(input.originalFileName)!==input.mimeType)throw new MediaHttpError(415,"BUILD_MEDIA_UPLOAD_TYPE_UNSUPPORTED");
  const bytes=Uint8Array.from(input.bytes);
  assertPrivateProjectFile(bytes,input.originalFileName,input.mimeType);
  const assetId=generatedProjectFileId(input);
  return retainOwnedUpload({...input,bytes},assetId,"file",ports=>ingestPrivateBuildProjectFile({...ports,originalFileName:input.originalFileName,mimeType:input.mimeType}),input.originalFileName);
}
