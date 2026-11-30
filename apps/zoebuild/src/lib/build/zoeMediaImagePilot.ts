import "server-only";
import { createHash } from "node:crypto";
import type { ZoeImageGenerationRequest, ZoeMediaProviderResult } from "./zoeMediaGenerationProvider";

// Retain the existing exported default for compatibility.
export {MEDIA_PILOT_DEFAULT_LIMIT as MEDIA_PILOT_DAILY_LIMIT} from "./zoeMediaPilotQuota";
export class MediaPilotError extends Error {
  constructor(readonly code: string, readonly status: number, readonly retryAt?: string) { super(code); }
}
export type MediaPilotInput = Omit<ZoeImageGenerationRequest,"reference"> & {
  requestId:string; referenceAssetId?:string;
};
export function mediaPilotEnabled(env: Readonly<Record<string,string|undefined>>, ownerId: string): boolean {
  return env.NODE_ENV === "development" && env.ZOEBUILD_MEDIA_PILOT_ENABLED === "1" &&
    env.ZOEBUILD_AI_CREDITS_ENFORCEMENT !== "required" &&
    !!ownerId && env.ZOEBUILD_MEDIA_PILOT_OWNER_ID === ownerId && !!env.OPENAI_API_KEY?.trim();
}
export function parseMediaPilotInput(value:unknown):MediaPilotInput {
  const bad=()=>{throw new MediaPilotError("MEDIA_PILOT_INPUT_INVALID",400);};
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
    aspectRatio:v.aspectRatio as MediaPilotInput["aspectRatio"],quality:v.quality as MediaPilotInput["quality"],
    background:v.background as MediaPilotInput["background"],
    ...(typeof v.referenceAssetId==="string"?{referenceAssetId:v.referenceAssetId}:{})};
}
export function mediaPilotFingerprint(input:MediaPilotInput,model:string):string {
  return createHash("sha256").update(JSON.stringify([model,input.kind,input.prompt,input.aspectRatio,
    input.quality,input.background,input.referenceAssetId??null])).digest("hex");
}
export type PilotState="dispatching"|"completed"|"uncertain";
export type PilotJob=Readonly<{id:string;assetId:string;state:string}>;
/** Claim is durable and exclusive. Never retry a provider or import after an
 * ambiguous outcome. A failed completion write also leaves a durable record. */
export async function runMediaImagePilot(port:{
  claim:()=>Promise<{fresh:boolean;job:PilotJob}>;
  generate:()=>Promise<ZoeMediaProviderResult>;
  ingest:(assetId:string,bytes:Uint8Array)=>Promise<void>;
  finish:(id:string,state:"completed"|"uncertain")=>Promise<void>;
}):Promise<PilotJob> {
  const {fresh,job}=await port.claim();
  if(!fresh)return job;
  try {
    const output=await port.generate();
    if(output.state!=="completed" || output.media.mimeType!=="image/png")throw Error("MEDIA_OUTPUT_NOT_IMAGE");
    await port.ingest(job.assetId,output.media.bytes);
    await port.finish(job.id,"completed");
    return {...job,state:"completed"};
  } catch {
    await port.finish(job.id,"uncertain").catch(()=>undefined);
    return {...job,state:"uncertain"};
  }
}
