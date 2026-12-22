import "server-only";
import {projectUploadAssetId} from "./projectUploadIdentity";
import {inspectPrivateRaster} from "./privateRasterInspection";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {MANAGED_BINARY_RESOURCE,ensureManagedBinaryResourceAccount,reservePlatformResourceInTransaction,finishPlatformResourceInTransaction} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {assertBuildMediaImageSignature,BuildMediaStorageError,type BuildMediaImageInspector} from "@zoeskoul/build-application";
import {MediaHttpError} from "./privateMediaTransport";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";

const MAX_BYTES=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
export function uploadedImageInspector(mimeType:string):BuildMediaImageInspector {
  return {async inspect(bytes){
    try{
      if(!["image/png","image/jpeg","image/webp"].includes(mimeType)||!bytes.length||bytes.length>MAX_BYTES)throw Error("format");
      assertBuildMediaImageSignature(bytes,mimeType);
      return await inspectPrivateRaster(Buffer.from(bytes),mimeType);
    }catch{throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");}
  }};
}
export function uploadedImageId(ownerId:string,buildProjectId:string,bytes:Uint8Array,destination?:Readonly<{folderId:string;name:string}>):string{
  return projectUploadAssetId(destination?["zoe-upload-folder-v1",ownerId,buildProjectId,destination.folderId,destination.name]:["zoe-upload-v1",ownerId,buildProjectId],bytes);
}
const operation=(ownerId:string,assetId:string)=>({userId:ownerId,resource:MANAGED_BINARY_RESOURCE,operationKey:`media-upload:${assetId}`});
/** The content-derived scope is a durable replay identity; R2 writes remain
 * immutable. A missing response retains the original hold, never frees it. */
export async function reserveUploadedProjectAsset(ownerId:string,assetId:string,bytes:number){
  const key=operation(ownerId,assetId);
  await prisma.$transaction(async tx=>{
    await ensureManagedBinaryResourceAccount(tx,ownerId);
    const result=await reservePlatformResourceInTransaction(tx,{...key,maximumUnits:BigInt(bytes)});
    if(result.kind==="capacity_required")throw new MediaHttpError(409,"MEDIA_STORAGE_CAPACITY_REQUIRED");
    if(result.state!=="reserved"&&result.state!=="settled")throw new MediaHttpError(409,"BUILD_MEDIA_UPLOAD_CONFLICT");
  });
}
export async function settleUploadedProjectAsset(ownerId:string,buildProjectId:string,assetId:string,sha256:string,bytes:number,kind:"image"|"file"|"video"){

  const key=operation(ownerId,assetId);
  await prisma.$transaction(async tx=>{
    const asset=await tx.buildMediaAsset.findFirst({where:{id:assetId,ownerId,buildProjectId,origin:"uploaded",kind,visibility:"private",state:"ready",sha256,byteLength:BigInt(bytes)},select:{id:true}});
    if(!asset)throw Error("BUILD_MEDIA_UPLOAD_RECEIPT_REQUIRED");
    await finishPlatformResourceInTransaction(tx,{...key,outcome:"settled",actualUnits:BigInt(bytes)});
  });
}
export async function hasSettledUploadedAsset(ownerId:string,buildProjectId:string,assetId:string,kind:"image"|"video"){
  const asset=await prisma.buildMediaAsset.findFirst({where:{id:assetId,ownerId,buildProjectId,kind,origin:"uploaded",visibility:"private",state:"ready",...(kind==="video"?{trashedAt:null}:{})},select:{byteLength:true}});
  if(!asset)return false;
  const key=operation(ownerId,assetId);
  const hold=await prisma.platformResourceReservation.findUnique({where:{userId_resource_operationKey:key}});
  return hold?.state==="settled"&&hold.maximumUnits===asset.byteLength&&hold.settledUnits===asset.byteLength;
}

export const hasSettledUploadedImage=(ownerId:string,buildProjectId:string,assetId:string)=>hasSettledUploadedAsset(ownerId,buildProjectId,assetId,"image");
