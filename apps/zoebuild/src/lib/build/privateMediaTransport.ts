/** Pure, dependency-light HTTP media transport rules. No database or credentials. */
import {isProjectAssetNameForMime} from "./projectFileOrganizationContract";
import {supportsSourceMediaDelivery} from "./sourceMediaDelivery";
import {BUILD_MEDIA_LIMITS,projectFileMimeForName} from "@zoeskoul/build-application";

export class MediaHttpError extends Error {
  constructor(readonly status:number,readonly code:string) {super(code);this.name="MediaHttpError";}
}
export function publicMediaMetadata(asset:Readonly<{
  id:string;kind:string;origin:string;mimeType:string;
  width:number|null;height:number|null;byteLength:number;altText:string|null;managedOriginal?:true;originalFileName?:string;
}>,buildProjectId:string) {
  return {id:asset.id,kind:asset.kind,origin:asset.origin,mimeType:asset.mimeType,
    width:asset.width,height:asset.height,byteLength:asset.byteLength,
    altText:asset.altText,...(asset.managedOriginal?{managedOriginal:true}:{}),
    ...(asset.originalFileName!==undefined?{originalFileName:asset.originalFileName}:{}),
    previewPath:`/api/build/projects/${encodeURIComponent(buildProjectId)}/media/${encodeURIComponent(asset.id)}`};
}
/** A declared Content-Length is only a hint; streamed bytes are bounded separately. */
export async function readPrivateMediaUpload(req:Request,maximumBytes:number=BUILD_MEDIA_LIMITS.imageBytes):Promise<Uint8Array> {
  const declared=req.headers.get("content-length");
  if(declared!==null && (!/^\d+$/.test(declared) ||
      Number(declared)>maximumBytes))
    throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");
  if(!req.body)throw new MediaHttpError(400,"BUILD_MEDIA_UPLOAD_EMPTY");
  const reader=req.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  try {
    while(true) {
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>maximumBytes)
        throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");
      chunks.push(Uint8Array.from(value));
    }
  } finally {
    await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
  if(size===0)throw new MediaHttpError(400,"BUILD_MEDIA_UPLOAD_EMPTY");
  const result=new Uint8Array(size);
  let offset=0;
  for(const part of chunks){result.set(part,offset);offset+=part.length;}
  return result;
}

/** Single video byte range, evaluated only after the complete private object
 * has passed its stored SHA-256 check. Multi-range is deliberately unsupported. */
export function privateVideoByteRange(value:string|null,size:number):{start:number;end:number}|null {
  if(value===null)return null;
  const match=/^bytes=(\d{0,16})-(\d{0,16})$/.exec(value);
  if(!match||match[0]!==value||(!match[1]&&!match[2])||!Number.isSafeInteger(size)||size<1)throw new MediaHttpError(416,"BUILD_MEDIA_RANGE_INVALID");
  const first=match[1]?Number(match[1]):null,last=match[2]?Number(match[2]):null;
  if((first!==null&&!Number.isSafeInteger(first))||(last!==null&&!Number.isSafeInteger(last)))throw new MediaHttpError(416,"BUILD_MEDIA_RANGE_INVALID");
  const start=first===null?Math.max(0,size-(last??0)):first;
  const end=first===null||last===null?size-1:Math.min(last,size-1);
  if(start>=size||end<start)throw new MediaHttpError(416,"BUILD_MEDIA_RANGE_INVALID");
  return {start,end};
}

/** Shared private response policy for bounded buffers and verified streams. */
export type PrivateMediaResponseInput={byteLength:number;mimeType:string;filenameStem:string;requestId:string;originalFileName?:string;downloadName?:string;sourceFile?:Readonly<{name:string;download:boolean}>};
export function privateMediaResponseShape(req:Request,input:PrivateMediaResponseInput,streaming=false){
 const {byteLength:size,mimeType,filenameStem,requestId}=input;
 if(!Number.isSafeInteger(size)||size<1)throw Error("BUILD_MEDIA_RESPONSE_INVALID");
 const attachment=input.originalFileName!==undefined||input.downloadName!==undefined;
 let disposition:string,contentType:string;
 if(input.sourceFile){
  const {name,download}=input.sourceFile;
  if(attachment||!name||/[\x00-\x1f\x7f/\\]/.test(name)||!supportsSourceMediaDelivery(name,mimeType))throw Error("BUILD_MEDIA_RESPONSE_INVALID");
  const filename=encodeURIComponent(name).replace(/['()*]/g,c=>`%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  disposition=`${download?"attachment":"inline"}; filename*=UTF-8''${filename}`;contentType=download?"application/octet-stream":mimeType;
 }else if(attachment){
  if(input.originalFileName!==undefined&&projectFileMimeForName(input.originalFileName)!==mimeType)throw Error("BUILD_MEDIA_RESPONSE_INVALID");
  const name=input.downloadName??input.originalFileName;
  if(typeof name!=="string"||(input.downloadName!==undefined&&!isProjectAssetNameForMime(name,mimeType)))throw Error("BUILD_MEDIA_RESPONSE_INVALID");
  const filename=encodeURIComponent(name).replace(/['()*]/g,c=>`%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  disposition=`attachment; filename*=UTF-8''${filename}`;contentType="application/octet-stream";
 }else{
  const extensions:Record<string,string>={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/avif":"avif","video/mp4":"mp4"};
  if(!Object.hasOwn(extensions,mimeType)||! /^[A-Za-z0-9_-]{1,180}$/.test(filenameStem))throw Error("BUILD_MEDIA_RESPONSE_INVALID");
  disposition=`inline; filename="${filenameStem}.${extensions[mimeType]}"`;contentType=mimeType;
 }
 const ranges=streaming||!!input.sourceFile||(!attachment&&mimeType==="video/mp4");
 let range:ReturnType<typeof privateVideoByteRange>=null;
 if(ranges&&req.method!=="HEAD")try{range=privateVideoByteRange(req.headers.get("range"),size);}
 catch{return {start:0,end:-1,status:416,headers:{"Content-Range":`bytes */${size}`,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","X-Request-Id":requestId}};}
 const start=range?.start??0,end=range?.end??size-1;
 return {start,end,status:range?206:200,headers:{
  "Content-Type":contentType,"Content-Length":String(end-start+1),
  ...(ranges?{"Accept-Ranges":"bytes"}:{}),...(range?{"Content-Range":`bytes ${start}-${end}/${size}`} : {}),
  "Content-Disposition":disposition,"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff",
  "Content-Security-Policy":"default-src 'none'; sandbox","X-Request-Id":requestId,
 }};
}
/** Shared private original/variant response. Call only after owner and byte integrity checks. */
export function privateMediaBytesResponse(req:Request,input:Omit<PrivateMediaResponseInput,"byteLength">&{bytes:Uint8Array}):Response {
 const shape=privateMediaResponseShape(req,{...input,byteLength:input.bytes.length});
 const headers=new Headers();for(const [k,v] of Object.entries(shape.headers))if(v!==undefined)headers.set(k,v);
 if(req.method==="HEAD"||shape.status===416)return new Response(null,{status:shape.status,headers});
 const data=new ArrayBuffer(shape.end-shape.start+1);new Uint8Array(data).set(input.bytes.subarray(shape.start,shape.end+1));
 return new Response(data,{status:shape.status,headers});
}
