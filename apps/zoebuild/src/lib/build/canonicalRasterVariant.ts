import "server-only";
import {ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";

/** The codec is shared by persistent website variants and ephemeral editor
 * thumbnails. The caller owns source authorization, byte integrity and budget. */
export async function renderCanonicalRasterVariant(input:Readonly<{
  bytes:Uint8Array;mimeType:string;maxPixels:number;width:number;height:number;
  quality:number;expectedWidth?:number;expectedHeight?:number;requireUchar?:boolean;
}>):Promise<Buffer>{
  const {default:sharp}=await import("sharp");
  const image=sharp(Buffer.from(input.bytes),{failOn:"warning",limitInputPixels:input.maxPixels,sequentialRead:true});
  try{
    const info=await image.metadata();
    const format=input.mimeType==="image/avif"?info.format==="heif"&&info.compression==="av1":
      ["image/png","image/jpeg","image/webp"].includes(input.mimeType)&&info.format===input.mimeType.slice(6);
    if(!format||(info.pages??1)!==1||!info.width||!info.height||info.width>ZOEBUILD_MEDIA_LIMITS.imageDimension||
       info.height>ZOEBUILD_MEDIA_LIMITS.imageDimension||info.width*info.height>input.maxPixels||
       (input.expectedWidth!==undefined&&info.width!==input.expectedWidth)||
       (input.expectedHeight!==undefined&&info.height!==input.expectedHeight)||
       (input.requireUchar&&info.depth!=="uchar"))throw Error("AGENT_MEDIA_OPTIMIZATION_SOURCE_INVALID");
    return await image.resize({width:input.width,height:input.height,fit:"inside",withoutEnlargement:true}).webp({quality:input.quality}).timeout({seconds:30}).toBuffer();
  }finally{image.destroy();}
}
