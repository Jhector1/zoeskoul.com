import "server-only";
import sharp from "sharp";
import {assertBuildMediaImageSignature} from "@zoeskoul/build-application";
import {ManagedBinaryRevisionError} from "./managedBinaryRevision";
import {isManagedNativeRasterMime} from "./managedNativeRasterPolicy";

const MAX_BYTES=5*1024*1024;
const MAX_PIXELS=16_000_000;
const MAX_DIMENSION=16_384;
function reject():never {throw new ManagedBinaryRevisionError("MANAGED_NATIVE_RASTER_DECODE_INVALID");}

/** Full bounded pixel decode. Store the original validated bytes, not a conversion.
 * Only still JPEG/WebP; never accept SVG, AVIF, video or animated images here. */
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
    if (info.format !== (mimeType === "image/jpeg" ? "jpeg" : "webp") ||
        (info.pages ?? 1)!==1 || !width || !height ||
        width>MAX_DIMENSION || height>MAX_DIMENSION || width*height>MAX_PIXELS) reject();
    const decoded=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
    if (decoded.info.width!==width || decoded.info.height!==height ||
        decoded.info.channels!==4 || decoded.data.length!==width*height*4) reject();
    return {mimeType,width,height};
  } catch {return reject();}
}
