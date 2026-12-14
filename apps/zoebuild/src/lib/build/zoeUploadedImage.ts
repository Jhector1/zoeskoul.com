import "server-only";
import {projectUploadAssetId} from "./projectUploadIdentity";
import sharp from "sharp";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {MANAGED_BINARY_RESOURCE,ensureManagedBinaryResourceAccount,reservePlatformResourceInTransaction,finishPlatformResourceInTransaction} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {assertBuildMediaImageSignature,BuildMediaStorageError,type BuildMediaImageInspector} from "@zoeskoul/build-application";
import {MediaHttpError} from "./privateMediaTransport";

const MAX_BYTES=20*1024*1024;
export function uploadedImageInspector(mimeType:string):BuildMediaImageInspector {
  return {async inspect(bytes){
    try{
      if(!["image/png","image/jpeg","image/webp"].includes(mimeType)||!bytes.length||bytes.length>MAX_BYTES)throw Error("format");
      assertBuildMediaImageSignature(bytes,mimeType);
      const image=sharp(Buffer.from(bytes),{failOn:"warning",limitInputPixels:16_000_000,sequentialRead:true});
      const m=await image.metadata();
      if(m.format!==mimeType.slice(6)||!m.width||!m.height||(m.pages??1)!==1||m.width*m.height>16_000_000)throw Error("dimensions");
      const decoded=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
      if(decoded.info.width!==m.width||decoded.info.height!==m.height||decoded.info.channels!==4||decoded.data.length!==m.width*m.height*4)throw Error("pixels");
      return {mimeType,width:m.width,height:m.height};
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
    const asset=await tx.buildMediaAsset.findFirst({where:{id:assetId,ownerId,buildProjectId,origin:"uploaded",kind,visibility:"private",state:"ready",sha256,byteLength:bytes},select:{id:true}});
    if(!asset)throw Error("BUILD_MEDIA_UPLOAD_RECEIPT_REQUIRED");
    await finishPlatformResourceInTransaction(tx,{...key,outcome:"settled",actualUnits:BigInt(bytes)});
  });
}
export async function hasSettledUploadedAsset(ownerId:string,buildProjectId:string,assetId:string,kind:"image"|"video"){
  const asset=await prisma.buildMediaAsset.findFirst({where:{id:assetId,ownerId,buildProjectId,kind,origin:"uploaded",visibility:"private",state:"ready",...(kind==="video"?{trashedAt:null}:{})},select:{byteLength:true}});
  if(!asset)return false;
  const key=operation(ownerId,assetId);
  const hold=await prisma.platformResourceReservation.findUnique({where:{userId_resource_operationKey:key}});
  return hold?.state==="settled"&&hold.maximumUnits===BigInt(asset.byteLength)&&hold.settledUnits===BigInt(asset.byteLength);
}

export const hasSettledUploadedImage=(ownerId:string,buildProjectId:string,assetId:string)=>hasSettledUploadedAsset(ownerId,buildProjectId,assetId,"image");
