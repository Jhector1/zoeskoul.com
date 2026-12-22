import "server-only";
import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {mkdtemp,readFile,rm,stat,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {planBuildMediaOptimization,type BuildMediaOptimizationProvider,type BuildMediaVariantInspector} from "@zoeskoul/build-application";

// Codec work only. The existing shared optimizer owns claims, inspection,
// storage and settlement. No shell, external URL, provider generation or secrets.
const MAX_INPUT=ZOEBUILD_MEDIA_LIMITS.optimizationBytes;
const MAX_VARIANT=2*1024*1024; // three inline variants stay below the native 8 MiB aggregate limit
const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const invalid=()=>Error("VIDEO_OPTIMIZATION_CODEC_INVALID");
function run(program:"ffmpeg"|"ffprobe",args:string[]):Promise<string>{
  return new Promise((resolve,reject)=>{
    execFile(program,args,{encoding:"utf8",timeout:30_000,killSignal:"SIGKILL",maxBuffer:512*1024,
      env:{PATH:process.env.PATH??"/usr/local/bin:/usr/bin:/bin",LANG:"C",NODE_ENV:"production"}},(error,stdout)=>{
      if(error)reject(invalid());else resolve(stdout);
    });
  });
}
async function withInput<T>(bytes:Uint8Array,ext:"mp4"|"jpg",work:(path:string,dir:string)=>Promise<T>):Promise<T>{
  if(!bytes.length||bytes.length>MAX_INPUT)throw invalid();
  const dir=await mkdtemp(join(tmpdir(),"zoe-video-"));
  try{const path=join(dir,`input.${ext}`);await writeFile(path,bytes,{mode:0o600,flag:"wx"});return await work(path,dir);}
  finally{await rm(dir,{recursive:true,force:true});}
}
const inputFlags=(mime:string)=>mime==="video/mp4"
  ? ["-protocol_whitelist","file,pipe","-f","mov","-enable_drefs","0","-use_absolute_path","0"]
  : ["-protocol_whitelist","file,pipe","-f","mjpeg"];
type ProbeStream={codec_type?:string;codec_name?:string;width?:number;height?:number};
type Probe={streams?:ProbeStream[];format?:{duration?:string;format_name?:string}};
async function inspectFile(path:string,mimeType:string,decode:boolean){
  const meta=JSON.parse(await run("ffprobe",["-v","error","-max_alloc","134217728",...inputFlags(mimeType),"-show_entries","stream=codec_type,codec_name,width,height:format=duration,format_name","-of","json",path])) as Probe;
  const videos=meta.streams?.filter(s=>s.codec_type==="video")??[];
  const audios=meta.streams?.filter(s=>s.codec_type==="audio")??[];
  const video=videos[0];const audio=audios[0];
  const width=video?.width??0,height=video?.height??0;
  if(videos.length!==1||audios.length>1||!video?.codec_name||!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>ZOEBUILD_MEDIA_LIMITS.rasterProcessingPixels||(audio&&!audio.codec_name))throw invalid();
  const mp4=mimeType==="video/mp4";
  const durationMs=mp4?Math.round(Number(meta.format?.duration)*1000):null;
  if(mp4?(!meta.format?.format_name?.split(",").includes("mp4")||!Number.isSafeInteger(durationMs)||durationMs===null||durationMs<1||durationMs>11_250):video.codec_name!=="mjpeg"||audios.length!==0)throw invalid();
  if(decode)await run("ffmpeg",["-nostdin","-hide_banner","-loglevel","error","-xerror","-max_alloc","134217728","-threads","2",...inputFlags(mimeType),"-i",path,"-map","0:v:0","-map","0:a:0?","-threads","2","-t","12","-f","null","-"]);
  return {mimeType,width,height,durationMs,hasAudio:audios.length===1,...(mp4?{videoCodec:video.codec_name,...(audio?{audioCodec:audio.codec_name!}:{})}:{})};
}
export const localVideoVariantInspector:BuildMediaVariantInspector={async inspect(bytes,mimeType){
  if(mimeType!=="video/mp4"&&mimeType!=="image/jpeg")throw invalid();
  if(mimeType==="video/mp4"&&Buffer.from(bytes.subarray(4,8)).toString("ascii")!=="ftyp")throw invalid();
  return withInput(bytes,mimeType==="video/mp4"?"mp4":"jpg",path=>inspectFile(path,mimeType,true));
}};
export async function checkLocalVideoCodec(){
  const encoders=await run("ffmpeg",["-hide_banner","-encoders"]);
  if(!/\blibx264\b/.test(encoders)||!/\bmjpeg\b/.test(encoders)||!/\baac\b/.test(encoders))throw invalid();
  await run("ffprobe",["-version"]);
}
export const localVideoOptimizer:BuildMediaOptimizationProvider={async optimize(input){
  const plan=planBuildMediaOptimization(input.source,input.scope,input.profileId);
  const {profile,source}=plan;
  if(profile.sourceKind!=="video"||source.mimeType!=="video/mp4"||input.bytes.length!==source.byteLength||sha(input.bytes)!==source.sha256||Buffer.from(input.bytes.subarray(4,8)).toString("ascii")!=="ftyp")throw invalid();
  return withInput(input.bytes,"mp4",async(path,dir)=>{
    const original=await inspectFile(path,"video/mp4",false);
    if(original.width!==source.width||original.height!==source.height||original.durationMs===null||Math.abs(original.durationMs-source.durationMs!)>250)throw invalid();
    const budget=Math.min(MAX_VARIANT,source.byteLength-1);
    const mp4=profile.mimeType==="video/mp4";
    const out=join(dir,mp4?"variant.mp4":"variant.jpg");
    const common=["-nostdin","-hide_banner","-loglevel","error","-xerror","-max_alloc","134217728","-threads","2",...inputFlags("video/mp4"),"-noautorotate","-i",path,"-map","0:v:0","-map_metadata","-1","-map_chapters","-1","-filter_threads","1","-vf",`scale=${plan.width}:${plan.height},setsar=1`,"-threads","2"];
    if(mp4){
      const audio=profile.audio&&original.hasAudio;
      const bitrate=Math.min(1_500_000,Math.floor(budget*8*0.70/(original.durationMs/1000))-(audio?64_000:0));
      if(bitrate<24_000)throw invalid();
      await run("ffmpeg",[...common,...(audio?["-map","0:a:0","-c:a","aac","-b:a","48k"]:["-an"]),"-c:v","libx264","-preset","veryfast","-pix_fmt","yuv420p","-b:v",String(bitrate),"-maxrate",String(bitrate),"-bufsize",String(bitrate),"-movflags","+faststart","-t","12","-fs",String(budget+1),"-f","mp4",out]);
    }else{
      await run("ffmpeg",[...common,"-an","-frames:v","1","-c:v","mjpeg","-q:v","5","-fs",String(budget+1),"-f","image2",out]);
    }
    const size=(await stat(out)).size;
    if(size<1||size>budget)throw invalid();
    const bytes=await readFile(out);
    const inspected=await inspectFile(out,profile.mimeType,false);
    if(inspected.width!==plan.width||inspected.height!==plan.height||(mp4&&(inspected.durationMs===null||Math.abs(inspected.durationMs-source.durationMs!)>250||inspected.videoCodec!=="h264"||inspected.hasAudio!==(profile.audio&&original.hasAudio))))throw invalid();
    return {variantIdentity:plan.variantIdentity,profileId:plan.profileId,sourceSha256:source.sha256,providerId:"ffmpeg",mimeType:profile.mimeType,bytes,sha256:sha(bytes)};
  });
}};
