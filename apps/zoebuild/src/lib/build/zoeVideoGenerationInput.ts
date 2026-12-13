import "server-only";
import {createHash} from "node:crypto";
import {MediaGenerationError} from "./zoeMediaGeneration";
import type {ZoeVideoGenerationRequest} from "./zoeMediaGenerationProvider";
export type VideoGenerationInput=Omit<ZoeVideoGenerationRequest,"reference"> & {requestId:string;referenceAssetId?:string};
export function parseVideoGenerationInput(value:unknown):VideoGenerationInput {
  const bad=():never=>{throw new MediaGenerationError("MEDIA_INPUT_INVALID",400);};
  if(!value || typeof value!=="object" || Array.isArray(value))return bad();
  const v=value as Record<string,unknown>;
  if(Object.keys(v).some(k=>!["requestId","kind","prompt","aspectRatio","durationSeconds","resolution","referenceAssetId"].includes(k)) ||
    typeof v.requestId!=="string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v.requestId) ||
    v.kind!=="video" || typeof v.prompt!=="string" || !v.prompt.trim() || v.prompt.length>4000 ||
    (v.aspectRatio!=="16:9"&&v.aspectRatio!=="9:16") || (v.durationSeconds!==5&&v.durationSeconds!==10) || (v.resolution!=="720p"&&v.resolution!=="360p") ||
    (v.referenceAssetId!==undefined && (typeof v.referenceAssetId!=="string" || !/^asset_[a-f0-9]{32}$/.test(v.referenceAssetId))))return bad();
  return {requestId:v.requestId,kind:"video",prompt:v.prompt.trim(),aspectRatio:v.aspectRatio,durationSeconds:v.durationSeconds,resolution:v.resolution,
    ...(typeof v.referenceAssetId==="string"?{referenceAssetId:v.referenceAssetId}:{})};
}
export function videoGenerationFingerprint(input:VideoGenerationInput,model:string):string {
  return createHash("sha256").update(JSON.stringify([model,input.kind,input.prompt,input.aspectRatio,input.durationSeconds,input.resolution,input.referenceAssetId??null])).digest("hex");
}
