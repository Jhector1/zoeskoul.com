import {isNativeAvMime} from "@zoeskoul/build-executor-contracts";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
/** Check format signature before staging. Actual demux/decode follows server-side. */
export function assertZipAvSignature(bytes:Uint8Array,mimeType:string):void{
 if(!isNativeAvMime(mimeType)||bytes.length<12||bytes.length>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)throw Error("ZIP_AV_SIGNATURE_INVALID");
 const b=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const at=(offset:number,s:string)=>b.toString("ascii",offset,offset+s.length)===s;
 const prefix=(...values:number[])=>values.every((v,i)=>b[i]===v);
 const ok=mimeType==="video/mp4"||mimeType==="audio/mp4"?at(4,"ftyp"):
  mimeType==="video/webm"?prefix(0x1a,0x45,0xdf,0xa3)&&b.subarray(0,4096).includes(Buffer.from("webm")):
  mimeType==="audio/mpeg"?at(0,"ID3")||(b[0]===0xff&&(b[1]!&0xe0)===0xe0):
  mimeType==="audio/wav"?at(0,"RIFF")&&at(8,"WAVE"):
  mimeType==="audio/ogg"?at(0,"OggS"):
  mimeType==="audio/flac"?at(0,"fLaC"):
  mimeType==="audio/aac"?(at(0,"ID3")||(b[0]===0xff&&(b[1]!&0xf6)===0xf0)):false;
 if(!ok)throw Error("ZIP_AV_SIGNATURE_INVALID");
}
