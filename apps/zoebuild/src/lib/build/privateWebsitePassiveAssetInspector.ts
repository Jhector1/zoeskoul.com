import "server-only";
import sharp from "sharp";
import {ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";
import {assertWebsitePassiveAssetStructure} from "./websitePassiveAssetStructure";
/** Fonts and icons are immutable opaque browser assets, not executed or
 * expanded by the platform. GIFs retain original bytes after bounded decode. */
export async function inspectPrivateWebsitePassiveAsset(bytes:Uint8Array,mimeType:string):Promise<{mimeType:string}> {
  assertWebsitePassiveAssetStructure(bytes,mimeType);
  if(mimeType==="image/gif"){
    const maxPixels=ZOEBUILD_MEDIA_LIMITS.rasterProcessingPixels;
    const maxDimension=ZOEBUILD_MEDIA_LIMITS.imageDimension;
    const image=sharp(Buffer.from(bytes),{animated:true,failOn:"warning",limitInputPixels:maxPixels,sequentialRead:true});
    const meta=await image.metadata();
    const height=meta.pageHeight??meta.height,width=meta.width,pages=meta.pages??1;
    if(meta.format!=="gif"||!height||!width||pages<1||height>maxDimension||width>maxDimension||height*width*pages>maxPixels)throw Error("WEBSITE_GIF_DECODE_INVALID");
    const raw=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
    if(raw.info.width!==width||raw.info.height!==height*pages||raw.info.channels!==4||raw.data.length!==width*height*pages*4)throw Error("WEBSITE_GIF_DECODE_INVALID");
  }
  return {mimeType};
}
