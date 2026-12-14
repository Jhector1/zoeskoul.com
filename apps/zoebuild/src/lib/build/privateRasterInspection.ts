import "server-only";
import sharp from "sharp";
import {BuildMediaStorageError} from "@zoeskoul/build-application";

/** Single native raster decoder for bounded buffers and verified private files.
 * The decoded pixel envelope remains independent of original encoded bytes. */
export async function inspectPrivateRaster(input:Buffer|string,mimeType:string){
 if(!["image/png","image/jpeg","image/webp"].includes(mimeType))throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");
 const image=sharp(input,{failOn:"warning",limitInputPixels:16_000_000,sequentialRead:true});
 try{
  const m=await image.metadata();
  if(m.format!==mimeType.slice(6)||!m.width||!m.height||(m.pages??1)!==1||m.width*m.height>16_000_000||m.width>16384||m.height>16384)throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");
  const decoded=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
  if(decoded.info.width!==m.width||decoded.info.height!==m.height||decoded.info.channels!==4||decoded.data.length!==m.width*m.height*4)throw new BuildMediaStorageError("BUILD_MEDIA_IMAGE_DECODE_INVALID");
  return {mimeType,width:m.width,height:m.height};
 }finally{image.destroy();}
}
