import "server-only";
import { createHash } from "node:crypto";
import type { ZoeImageGenerationRequest, ZoeMediaProviderResult } from "./zoeMediaGenerationProvider";

export class MediaGenerationError extends Error {
  constructor(readonly code: string, readonly status: number, readonly retryAt?: string) { super(code); }
}
export type MediaGenerationInput = Omit<ZoeImageGenerationRequest,"reference"> & {
  requestId:string; referenceAssetId?:string;
};
export function parseMediaGenerationInput(value:unknown):MediaGenerationInput {
  const bad=()=>{throw new MediaGenerationError("MEDIA_INPUT_INVALID",400);};
  if (!value || typeof value!=="object" || Array.isArray(value)) return bad();
  const v=value as Record<string,unknown>;
  if (Object.keys(v).some(k=>!["requestId","kind","prompt","aspectRatio","quality","background","referenceAssetId"].includes(k)) ||
    typeof v.requestId!=="string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v.requestId) ||
    v.kind!=="image" || typeof v.prompt!=="string" || !v.prompt.trim() || v.prompt.length>4000 ||
    !["1:1","3:2","2:3"].includes(v.aspectRatio as string) ||
    !["low","medium","high"].includes(v.quality as string) ||
    !["opaque","transparent"].includes(v.background as string) ||
    (v.referenceAssetId!==undefined && (typeof v.referenceAssetId!=="string" || !/^[A-Za-z0-9_-]{10,128}$/.test(v.referenceAssetId)))) return bad();
  return {requestId:v.requestId,kind:"image",prompt:v.prompt.trim(),
    aspectRatio:v.aspectRatio as MediaGenerationInput["aspectRatio"],quality:v.quality as MediaGenerationInput["quality"],
    background:v.background as MediaGenerationInput["background"],
    ...(typeof v.referenceAssetId==="string"?{referenceAssetId:v.referenceAssetId}:{})};
}
export function mediaGenerationFingerprint(input:MediaGenerationInput,model:string):string {
  return createHash("sha256").update(JSON.stringify([model,input.kind,input.prompt,input.aspectRatio,
    input.quality,input.background,input.referenceAssetId??null])).digest("hex");
}
export type MediaGenerationState="dispatching"|"completed"|"uncertain";
export type MediaGenerationJob=Readonly<{id:string;assetId:string;state:string}>;
/** Claim is durable and exclusive. Never retry a provider or import after an
 * ambiguous outcome. A failed completion write also leaves a durable record. */
export async function runMediaImageGeneration(port:{
  claim:()=>Promise<{fresh:boolean;job:MediaGenerationJob}>;
  generate:()=>Promise<ZoeMediaProviderResult>;
  ingest:(assetId:string,bytes:Uint8Array)=>Promise<void>;
  finish:(id:string,state:"completed"|"uncertain")=>Promise<void>;
  /** Internal credit-funded completion: settle before marking completed. */
  completeWithEvidence?:(job:MediaGenerationJob,result:Extract<ZoeMediaProviderResult,{state:"completed"}>)=>Promise<MediaGenerationJob>;
}):Promise<MediaGenerationJob> {
  const {fresh,job}=await port.claim();
  if(!fresh)return job;
  try {
    const output=await port.generate();
    if(output.state!=="completed" || output.media.mimeType!=="image/png")throw Error("MEDIA_OUTPUT_NOT_IMAGE");
    await port.ingest(job.assetId,output.media.bytes);
    if(port.completeWithEvidence)return await port.completeWithEvidence(job,output);
    await port.finish(job.id,"completed");
    return {...job,state:"completed"};
  } catch {
    await port.finish(job.id,"uncertain").catch(()=>undefined);
    return {...job,state:"uncertain"};
  }
}
