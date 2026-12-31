import {BUILD_MEDIA_OPTIMIZATION_MAX_BYTES,planBuildMediaOptimization,type BuildMediaAsset,type BuildMediaProjectScope,type BuildMediaOptimizationProfileId} from "@zoeskoul/build-contracts";
import {BuildMediaStorageError} from "./projectMediaStorage";

/** Minimal binding surface from Cloudflare's Workers APIs. No HTTP handler,
 * API token, deployment configuration or public R2 URL is introduced here. */
type Stream=ReadableStream<Uint8Array>;
type ImageOutput={response():Response|Promise<Response>};
type ImageTransform={output(options:{format:"image/webp";quality:number}):ImageOutput|Promise<ImageOutput>};
type MediaOutput={response():Promise<Response>};
type MediaTransform={output(options:{mode:"video";duration:string;time:string;audio:boolean}|{mode:"frame";time:string;format:"jpg"}):MediaOutput};
export interface CloudflareOptimizationBindings {
  IMAGES:{input(stream:Stream):{transform(options:{width:number;fit:"scale-down"}):ImageTransform}};
  MEDIA:{input(stream:Stream):{transform(options:{width:number;height:number;fit:"contain"}):MediaTransform}};
}
export type BuildMediaOptimizationInput=Readonly<{scope:BuildMediaProjectScope;source:BuildMediaAsset;profileId:BuildMediaOptimizationProfileId;bytes:Uint8Array}>;
export type BuildMediaOptimizationOutput=Readonly<{variantIdentity:string;mimeType:string;bytes:Uint8Array;sha256:string;sourceSha256:string;profileId:BuildMediaOptimizationProfileId;providerId:string}>;
export interface BuildMediaOptimizationProvider {
  optimize(input:BuildMediaOptimizationInput):Promise<BuildMediaOptimizationOutput>;
}
const fail=(code:string):never=>{throw new BuildMediaStorageError(code);};
async function digest(bytes:Uint8Array){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer)),b=>b.toString(16).padStart(2,"0")).join("");}
async function boundedResponse(response:Response,mimeType:string):Promise<Uint8Array>{
  if(!response.ok||!response.body||response.headers.get("content-type")?.split(";")[0]?.trim()!==mimeType){await response.body?.cancel().catch(()=>undefined);return fail("BUILD_MEDIA_OPTIMIZATION_OUTPUT_INVALID");}
  const declared=response.headers.get("content-length");
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>BUILD_MEDIA_OPTIMIZATION_MAX_BYTES)){await response.body.cancel().catch(()=>undefined);return fail("BUILD_MEDIA_OPTIMIZATION_OUTPUT_TOO_LARGE");}
  const reader=response.body.getReader();const parts:Uint8Array[]=[];let size=0;
  try{
    for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;
      if(size>BUILD_MEDIA_OPTIMIZATION_MAX_BYTES)return fail("BUILD_MEDIA_OPTIMIZATION_OUTPUT_TOO_LARGE");parts.push(next.value);}
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  if(!size||(declared!==null&&Number(declared)!==size))return fail("BUILD_MEDIA_OPTIMIZATION_OUTPUT_INVALID");
  const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}return bytes;
}
/** Transform only known, authorized immutable originals. Returned bytes are
 * candidates: caller must independently inspect before immutable R2 commit.
 * No credentials, paid AI generation, arbitrary URLs or persistent writes. */
export function createCloudflareMediaOptimizer(bindings:CloudflareOptimizationBindings):BuildMediaOptimizationProvider {
  return {async optimize(input){
    const plan=planBuildMediaOptimization(input.source,input.scope,input.profileId);
    const {profile,source,width,height}=plan;
    if(!(input.bytes instanceof Uint8Array)||input.bytes.byteLength!==source.byteLength)return fail("BUILD_MEDIA_OPTIMIZATION_SOURCE_INTEGRITY");
    const original=Uint8Array.from(input.bytes);
    if(await digest(original)!==source.sha256)return fail("BUILD_MEDIA_OPTIMIZATION_SOURCE_INTEGRITY");
    const stream=new Blob([original.buffer]).stream();
    let response:Response;
    if(profile.sourceKind==="image"){
      const result=await bindings.IMAGES.input(stream).transform({width,fit:"scale-down"}).output({format:"image/webp",quality:profile.quality});
      response=await result.response();
    }else{
      const transform=bindings.MEDIA.input(stream).transform({width,height,fit:"contain"});
      // Round the requested extraction interval UP so the 5.035s source is not
      // shortened by the request. Independent inspection must verify duration.
      response=await (profile.mimeType==="video/mp4"?transform.output({mode:"video",time:"0s",duration:`${Math.ceil(source.durationMs!/1000)}s`,audio:profile.audio}):transform.output({mode:"frame",time:"0s",format:"jpg"})).response();
    }
    const bytes=await boundedResponse(response,profile.mimeType);
    return {variantIdentity:plan.variantIdentity,mimeType:profile.mimeType,bytes,sha256:await digest(bytes),sourceSha256:source.sha256,profileId:plan.profileId,providerId:"cloudflare"};
  }};
}
