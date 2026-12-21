import "server-only";
import {execFile} from "node:child_process";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {isNativeAvMime,type NativeAvMime} from "@zoeskoul/build-executor-contracts";

import {assertZipAvSignature} from "./quickImportAvSignature";

const formats:Record<NativeAvMime,{ext:string;demux:string;audio:readonly string[];video?:readonly string[]}>={
 "video/mp4":{ext:"mp4",demux:"mov",audio:["aac","mp3"],video:["h264","av1","hevc"]},
 "video/webm":{ext:"webm",demux:"matroska",audio:["opus","vorbis"],video:["vp8","vp9","av1"]},
 "audio/mpeg":{ext:"mp3",demux:"mp3",audio:["mp3"]},
 "audio/mp4":{ext:"m4a",demux:"mov",audio:["aac","alac"]},
 "audio/wav":{ext:"wav",demux:"wav",audio:["pcm_s16le","pcm_s24le","pcm_s32le","pcm_u8","pcm_f32le","pcm_f64le"]},
 "audio/ogg":{ext:"ogg",demux:"ogg",audio:["opus","vorbis","flac"]},
 "audio/aac":{ext:"aac",demux:"aac",audio:["aac"]},
 "audio/flac":{ext:"flac",demux:"flac",audio:["flac"]},
};
const fail=()=>Error("ZIP_AV_INVALID_OR_CODEC_UNAVAILABLE");
function run(program:"ffprobe"|"ffmpeg",args:string[]):Promise<string>{
 return new Promise((resolve,reject)=>execFile(program,args,{
  encoding:"utf8",timeout:20_000,killSignal:"SIGKILL",maxBuffer:256*1024,
  env:{PATH:process.env.PATH??"/usr/local/bin:/usr/bin:/bin",LANG:"C",NODE_ENV:process.env.NODE_ENV??"production"},
 },(error,stdout)=>error?reject(fail()):resolve(stdout)));
}
type Stream={codec_type?:string;codec_name?:string;width?:number;height?:number;channels?:number;sample_rate?:string;disposition?:{attached_pic?:number}};
export async function inspectQuickImportAv(bytes:Uint8Array,mimeType:string):Promise<{mimeType:string}>{
 assertZipAvSignature(bytes,mimeType);
 if(!isNativeAvMime(mimeType))throw fail();
 const f=formats[mimeType];
 const dir=await mkdtemp(join(tmpdir(),"zoebuild-zip-av-"));
 try{
  const path=join(dir,"asset."+f.ext);await writeFile(path,bytes,{mode:0o600,flag:"wx"});
  const flags=["-protocol_whitelist","file,pipe","-f",f.demux,...(f.demux==="mov"?["-enable_drefs","0","-use_absolute_path","0"]:[])];
  const probe=JSON.parse(await run("ffprobe",["-v","error","-max_alloc","134217728",...flags,"-show_entries","stream=codec_type,codec_name,width,height,channels,sample_rate:stream_disposition=attached_pic:format=duration","-of","json",path])) as {streams?:Stream[];format?:{duration?:string}};
  const streams=probe.streams??[],duration=Number(probe.format?.duration);
  const video=streams.filter(s=>s.codec_type==="video"&&s.disposition?.attached_pic!==1);
  const audio=streams.filter(s=>s.codec_type==="audio");
  if(streams.length>4||!Number.isFinite(duration)||duration<=0||duration>(f.video?120:600)||audio.length>1||
   audio.some(s=>!f.audio.includes(s.codec_name??"")||!Number.isSafeInteger(s.channels)||Number(s.channels)<1||Number(s.channels)>8||!Number.isSafeInteger(Number(s.sample_rate))||Number(s.sample_rate)<8000||Number(s.sample_rate)>192000)||
   (f.video?video.length!==1||video.some(s=>!f.video!.includes(s.codec_name??"")||!Number.isSafeInteger(s.width)||!Number.isSafeInteger(s.height)||Number(s.width)<1||Number(s.height)<1||Number(s.width)*Number(s.height)>8_294_400):video.length!==0||audio.length!==1))throw fail();
  const maps=f.video?["-map","0:V:0","-map","0:a:0?"]:["-map","0:a:0"];
  await run("ffmpeg",["-nostdin","-hide_banner","-loglevel","error","-xerror","-max_alloc","134217728","-threads","2",...flags,"-i",path,...maps,"-threads","2","-f","null","-"]);
  return {mimeType};
 }finally{await rm(dir,{recursive:true,force:true});}
}
