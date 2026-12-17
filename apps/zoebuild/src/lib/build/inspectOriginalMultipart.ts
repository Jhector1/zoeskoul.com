import "server-only";
import {assertPrivateProjectFile,R2_ORIGINAL_RANGE_BYTES,BuildMediaStorageError} from "@zoeskoul/build-application";
import {inspectPrivateMp4Ranges} from "./privateMp4Inspector";
import type {MultipartSession} from "./durableOriginalMultipart";
import {PrivateStreamingJsonValidator} from "./privateStreamingJson";
import {MediaHttpError} from "./privateMediaTransport";

/** Metadata-only admission of already SHA-256-verified originals. Text is
 * validated incrementally; PDF/Office/ZIP remain opaque download-only bytes.
 * JSON is syntax-validated incrementally; images still need the decoder. */
export async function inspectLargeOriginalMultipart(s:Pick<MultipartSession,"kind"|"byteLength"|"name"|"mimeType">,read:(start:number,end:number)=>Promise<Uint8Array>){
 const invalid=()=>new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
 const exact=async(start:number,end:number)=>{
  const bytes=await read(start,end);if(bytes.byteLength!==end-start+1)throw Error("BUILD_MEDIA_MULTIPART_LENGTH_MISMATCH");return bytes;
 };
 if(s.kind==="video"){
  const m=await inspectPrivateMp4Ranges(s.byteLength,exact);return {width:m.width,height:m.height,durationMs:m.durationMs};
 }
 if(s.kind!=="file")throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_INSPECTOR_REQUIRED");
 if(s.mimeType==="application/pdf"||s.mimeType==="application/zip"||s.mimeType.startsWith("application/vnd.openxmlformats-officedocument.")){
  assertPrivateProjectFile(await exact(0,Math.min(s.byteLength,5)-1),s.name,s.mimeType);
 }else{
  // Reuse canonical filename/MIME validation. For JSON, the smallest valid
  // document is a scalar, rather than the generic text sentinel.
  const json=s.mimeType==="application/json"?new PrivateStreamingJsonValidator():null;
  assertPrivateProjectFile(Uint8Array.of(json?48:65),s.name,s.mimeType);
  const decoder=new TextDecoder("utf-8",{fatal:true});
  const consume=(bytes?:Uint8Array)=>{
   try{
    const text=bytes===undefined?decoder.decode():decoder.decode(bytes,{stream:true});
    if(text.includes("\u0000"))throw invalid();
    json?.write(text);
   }catch{throw invalid();}
  };
  // Do not classify a failed provider read as deterministic format rejection.
  for(let start=0;start<s.byteLength;start+=R2_ORIGINAL_RANGE_BYTES){
   const bytes=await exact(start,Math.min(s.byteLength,start+R2_ORIGINAL_RANGE_BYTES)-1);
   consume(bytes);
  }
  consume();
  try{json?.finish();}catch{throw invalid();}
 }
 return {width:null,height:null,durationMs:null};
}
