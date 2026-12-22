import "server-only";
import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application";
import sharp from "sharp";
import {BuildMediaStorageError,BUILD_MEDIA_LIMITS,isBuildMediaRasterProcessingEligible} from "@zoeskoul/build-application";

/** Single native raster decoder for bounded buffers and verified private files.
 * The decoded pixel envelope remains independent of original encoded bytes. */
export async function inspectPrivateRaster(input:Buffer|string,mimeType:string){
 if(!["image/png","image/jpeg","image/webp"].includes(mimeType))throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");
 const image=sharp(input,{failOn:"warning",limitInputPixels:ZOEBUILD_MEDIA_LIMITS.rasterProcessingPixels,sequentialRead:true});
 try{
  const m=await image.metadata();
  if(m.format!==mimeType.slice(6)||!m.width||!m.height||(m.pages??1)!==1||!isBuildMediaRasterProcessingEligible(m.width,m.height))throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");
  const decoded=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
  if(decoded.info.width!==m.width||decoded.info.height!==m.height||decoded.info.channels!==4||decoded.data.length!==m.width*m.height*4)throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");
  return {mimeType,width:m.width,height:m.height};
 }finally{image.destroy();}
}

/** Original-only admission. Header inspection does not claim a successful pixel
 * decode. The owner may download the exact original; oversized rasters are
 * excluded from inline delivery and the generic processing read boundary.
 * The existing metadata dimension envelope is still a representation guard. */
export async function inspectPrivateOriginalRaster(input:Buffer|string,mimeType:string){
 if(!["image/png","image/jpeg","image/webp"].includes(mimeType))throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");
 const header=sharp(input,{failOn:"warning",limitInputPixels:false,sequentialRead:true});
 let width:number,height:number;
 try{
  const m=await header.metadata();
  if(m.format!==mimeType.slice(6)||!m.width||!m.height||(m.pages??1)!==1||m.width>BUILD_MEDIA_LIMITS.imageDimension||m.height>BUILD_MEDIA_LIMITS.imageDimension)throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");
  width=m.width;height=m.height;
 }catch(error){if(typeof input==="string")throw error;throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");}
 finally{header.destroy();}
 if(isBuildMediaRasterProcessingEligible(width,height)){
  try{return await inspectPrivateRaster(input,mimeType);}
  catch(error){if(typeof input==="string")throw error;throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");}
 }
 return {mimeType,width,height};
}
