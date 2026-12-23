import "server-only";
import {execFile} from "node:child_process";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {isNativeAvMime,NATIVE_AV_DECODE_PROFILES,ZOEBUILD_NATIVE_AV_DECODE_LIMITS as limits} from "@zoeskoul/build-executor-contracts";

import {assertZipAvSignature} from "./quickImportAvSignature";

const fail=()=>Error("ZIP_AV_INVALID_OR_CODEC_UNAVAILABLE");
function run(program:"ffprobe"|"ffmpeg",args:string[]):Promise<string>{
 return new Promise((resolve,reject)=>execFile(program,args,{
  encoding:"utf8",timeout:limits.timeoutMs,killSignal:"SIGKILL",maxBuffer:limits.maxOutputBytes,
  env:{PATH:process.env.PATH??"/usr/local/bin:/usr/bin:/bin",LANG:"C",NODE_ENV:process.env.NODE_ENV??"production"},
 },(error,stdout)=>{
  if(!error){resolve(stdout);return;}
  // Missing executable, timeout or host resource failure is not proof that
  // the original bytes are invalid. Durable library intake can retry it.
  if(typeof error.code==="string"||error.killed||error.signal){reject(Error("ZIP_AV_INSPECTOR_UNAVAILABLE"));return;}
  reject(fail());
 }));
}
type Stream={codec_type?:string;codec_name?:string;width?:number;height?:number;channels?:number;sample_rate?:string;disposition?:{attached_pic?:number}};
export async function inspectQuickImportAv(bytes:Uint8Array,mimeType:string):Promise<{mimeType:string}>{
 assertZipAvSignature(bytes,mimeType);
 if(!isNativeAvMime(mimeType))throw fail();
 const f=NATIVE_AV_DECODE_PROFILES[mimeType];
 const dir=await mkdtemp(join(tmpdir(),"zoebuild-zip-av-"));
 try{
  const path=join(dir,"asset."+f.ext);await writeFile(path,bytes,{mode:0o600,flag:"wx"});
  const flags=["-protocol_whitelist","file,pipe","-f",f.demux,...(f.demux==="mov"?["-enable_drefs","0","-use_absolute_path","0"]:[])];
  const probe=JSON.parse(await run("ffprobe",["-v","error","-max_alloc",String(limits.maxAllocationBytes),...flags,"-show_entries","stream=codec_type,codec_name,width,height,channels,sample_rate:stream_disposition=attached_pic:format=duration","-of","json",path])) as {streams?:Stream[];format?:{duration?:string}};
  const streams=probe.streams??[],duration=Number(probe.format?.duration);
  const video=streams.filter(s=>s.codec_type==="video"&&s.disposition?.attached_pic!==1);
  const audio=streams.filter(s=>s.codec_type==="audio");
  if(streams.length>limits.maxStreams||!Number.isFinite(duration)||duration<=0||duration>(f.video?limits.maxVideoSeconds:limits.maxAudioSeconds)||audio.length>limits.maxAudioStreams||
   audio.some(s=>!f.audio.includes(s.codec_name??"")||!Number.isSafeInteger(s.channels)||Number(s.channels)<limits.minChannels||Number(s.channels)>limits.maxChannels||!Number.isSafeInteger(Number(s.sample_rate))||Number(s.sample_rate)<limits.minSampleRate||Number(s.sample_rate)>limits.maxSampleRate)||
   (f.video?video.length!==1||video.some(s=>!f.video!.includes(s.codec_name??"")||!Number.isSafeInteger(s.width)||!Number.isSafeInteger(s.height)||Number(s.width)<1||Number(s.height)<1||Number(s.width)*Number(s.height)>limits.maxVideoPixels):video.length!==0||audio.length!==1))throw fail();
  const maps=f.video?["-map","0:V:0","-map","0:a:0?"]:["-map","0:a:0"];
  await run("ffmpeg",["-nostdin","-hide_banner","-loglevel","error","-xerror","-max_alloc",String(limits.maxAllocationBytes),"-threads",String(limits.threads),...flags,"-i",path,...maps,"-threads",String(limits.threads),"-f","null","-"]);
  return {mimeType};
 }finally{await rm(dir,{recursive:true,force:true});}
}
