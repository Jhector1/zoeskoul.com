/** Explicit local acceptance: one image profile, no AI generation, no production Worker. */
import {describe,it,expect} from "vitest";
import {createHash} from "node:crypto";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {planBuildMediaOptimization,BUILD_MEDIA_OPTIMIZATION_MAX_BYTES,type BuildMediaOptimizationProvider,type BuildMediaVariantInspector} from "@zoeskoul/build-application";
import {ensureZoePrivateMediaVariant} from "./zoeMediaOptimizationServer";
import {requireLocalMediaOptimizationDatabase} from "./mediaOptimizationAcceptanceGuard.test-support";
const ownerId="cmt3w1ug9000eohdlocehhcs3",buildProjectId="cmwvhkw410005u0dl1vc91xye";
const videoAsset="asset_f72113f4f990400db8549b64edf5470f",imageAsset="asset_b8249e98757d4b999cd6ae1112ab3d0b";
const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
function tool(name:string,args:string[]){const r=spawnSync(name,args,{encoding:"utf8",timeout:45000,maxBuffer:1024*1024});if(r.status!==0||r.error||r.signal)throw Error("MEDIA_OPTIMIZATION_DECODER_FAILED:"+name);return r.stdout;}
const inspector:BuildMediaVariantInspector={async inspect(bytes,expectedMimeType){
  if(expectedMimeType!=="image/webp")throw Error("MEDIA_OPTIMIZATION_PILOT_WEBP_ONLY");
  const dir=mkdtempSync(join(tmpdir(),"zoe-opt-inspect-"));try{
    const path=join(dir,"output.webp");writeFileSync(path,bytes,{mode:0o600});
    const info=JSON.parse(tool("ffprobe",["-v","error","-protocol_whitelist","file,pipe","-show_entries","stream=codec_type,codec_name,width,height","-of","json",path])) as {streams:{codec_type:string;codec_name:string;width?:number;height?:number}[]};
    const v=info.streams[0];if(info.streams.length!==1||!v||v.codec_type!=="video"||v.codec_name!=="webp"||!v.width||!v.height||v.width>800||v.height>800)throw Error("MEDIA_OPTIMIZATION_IMAGE_INVALID");
    tool("ffmpeg",["-nostdin","-v","error","-xerror","-threads","2","-protocol_whitelist","file,pipe","-i",path,"-map","0:v:0","-f","null","-"]);
    return {mimeType:"image/webp",width:v.width,height:v.height,durationMs:null,hasAudio:false};
  }finally{rmSync(dir,{recursive:true,force:true});}
}};
describe.skipIf(process.env.ZOEBUILD_MEDIA_OPTIMIZATION_LIVE!=="1")("MEDIA4E2C local image optimization",()=>{
  it("reuses ready video, optimizes one existing image at most once and reuses it",async()=>{
    try{
      await requireLocalMediaOptimizationDatabase(ownerId);
      const endpoint=new URL(process.env.ZOEBUILD_MEDIA_OPTIMIZATION_LOCAL_ENDPOINT??"");const token=process.env.ZOEBUILD_MEDIA_OPTIMIZATION_LOCAL_TOKEN??"";
      if(endpoint.protocol!=="http:"||endpoint.hostname!=="127.0.0.1"||!endpoint.port||endpoint.pathname!=="/optimize"||endpoint.search||endpoint.hash||endpoint.username||endpoint.password||! /^[a-f0-9]{64}$/.test(token))throw Error("MEDIA_OPTIMIZATION_LOCAL_ENDPOINT_REFUSED");
      let calls=0;
      const provider:BuildMediaOptimizationProvider={async optimize(input){
        if(++calls!==1||input.source.id!==imageAsset||input.source.kind!=="image"||input.source.mimeType!=="image/png"||input.profileId!=="image-card-v1")throw Error("MEDIA_OPTIMIZATION_PILOT_SCOPE_REFUSED");
        const plan=planBuildMediaOptimization(input.source,input.scope,input.profileId);
        const r=await fetch(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(120000),headers:{authorization:`Bearer ${token}`,"content-type":"image/png","x-source-width":String(input.source.width),"x-source-height":String(input.source.height),"x-source-sha256":input.source.sha256},body:Uint8Array.from(input.bytes).buffer});
        if(!r.ok||r.headers.get("content-type")!=="image/webp"||!r.body)throw Error("MEDIA_OPTIMIZATION_PROVIDER_FAILED");
        const reader=r.body.getReader();const chunks:Uint8Array[]=[];let length=0;try{for(;;){const next=await reader.read();if(next.done)break;length+=next.value.length;if(length>BUILD_MEDIA_OPTIMIZATION_MAX_BYTES)throw Error("MEDIA_OPTIMIZATION_OUTPUT_TOO_LARGE");chunks.push(next.value);}}finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
        const bytes=Buffer.concat(chunks);const sha256=sha(bytes);if(!length||sha256!==r.headers.get("x-output-sha256"))throw Error("MEDIA_OPTIMIZATION_OUTPUT_INTEGRITY");
        return {variantIdentity:plan.variantIdentity,sourceSha256:input.source.sha256,profileId:plan.profileId,providerId:"cloudflare",mimeType:"image/webp",bytes,sha256};
      }};
      const base={userId:ownerId,buildProjectId,provider,inspector};
      const video=await ensureZoePrivateMediaVariant({...base,assetId:videoAsset,profileId:"video-mobile-v1"});expect(video).toMatchObject({state:"ready",reused:true});expect(calls).toBe(0);
      // Guard against picking a non-PNG or other project's asset before reserving spend.
      const image=await prisma.buildMediaAsset.findFirst({where:{id:imageAsset,ownerId,buildProjectId,kind:"image",mimeType:"image/png",state:"ready",visibility:"private"},select:{sha256:true,byteLength:true}});
      if(!image)throw Error("MEDIA_OPTIMIZATION_PILOT_IMAGE_NOT_FOUND");
      const input={...base,assetId:imageAsset,profileId:"image-card-v1" as const};
      const first=await ensureZoePrivateMediaVariant(input);if(first.state!=="ready")throw Error("MEDIA_OPTIMIZATION_RESERVED_OR_BLOCKED_NO_RETRY");
      expect(first.variant.sourceSha256).toBe(image.sha256);expect(first.variant.byteLength).toBeLessThan(Number(image.byteLength));expect(first.variant.mimeType).toBe("image/webp");
      const count=calls;const replay=await ensureZoePrivateMediaVariant(input);expect(replay).toEqual({state:"ready",variant:first.variant,reused:true});expect(calls).toBe(count);
      const original=await prisma.buildMediaAsset.findUnique({where:{id:imageAsset},select:{sha256:true,byteLength:true}});expect(original).toEqual(image);
      console.log(JSON.stringify({profile:first.variant.profileId,originalBytes:Number(image.byteLength),optimizedBytes:first.variant.byteLength,width:first.variant.width,height:first.variant.height,sha256:first.variant.sha256,sourceSha256:first.variant.sourceSha256,providerCalls:calls,replayReused:true,videoReused:true}));
      console.log("MEDIA4E2C_LIVE_CACHE_MISS=PASS NEW_AI_GENERATIONS=0");
    }finally{await prisma.$disconnect();}
  },240000);
});
