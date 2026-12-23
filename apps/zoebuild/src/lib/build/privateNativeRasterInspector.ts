import "server-only";
import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application";
import sharp from "sharp";
import {assertBuildMediaImageSignature} from "@zoeskoul/build-application";
import {ManagedBinaryRevisionError} from "./managedBinaryRevision";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {isManagedNativeRasterMime} from "./managedNativeRasterPolicy";

const MAX_BYTES=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
const MAX_PIXELS=ZOEBUILD_MEDIA_LIMITS.rasterProcessingPixels;
const MAX_DIMENSION=ZOEBUILD_MEDIA_LIMITS.imageDimension;
function reject():never {throw new ManagedBinaryRevisionError("MANAGED_NATIVE_RASTER_DECODE_INVALID");}

/** Full bounded pixel decode. Store the original validated bytes, not a conversion.
 * Only still JPEG/WebP/AVIF; never accept SVG, video or animated images here. */
export async function inspectPrivateNativeRaster(bytes:Uint8Array,mimeType:string):Promise<Readonly<{
  mimeType:string; width:number; height:number;
}>> {
  if (!isManagedNativeRasterMime(mimeType) || !(bytes instanceof Uint8Array) ||
      !bytes.length || bytes.length>MAX_BYTES) reject();
  try {
    assertBuildMediaImageSignature(bytes,mimeType);
    const image=sharp(Buffer.from(bytes),{failOn:"warning",limitInputPixels:MAX_PIXELS,sequentialRead:true});
    const info=await image.metadata();
    const width=info.width, height=info.height;
    const correctFormat=mimeType==="image/avif"?info.format==="heif"&&info.compression==="av1":info.format===(mimeType==="image/jpeg"?"jpeg":"webp");
    if (!correctFormat ||
        (info.pages ?? 1)!==1 || !width || !height ||
        width>MAX_DIMENSION || height>MAX_DIMENSION || width*height>MAX_PIXELS) reject();
    const decoded=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
    if (decoded.info.width!==width || decoded.info.height!==height ||
        decoded.info.channels!==4 || decoded.data.length!==width*height*4) reject();
    return {mimeType,width,height};
  } catch {return reject();}
}
