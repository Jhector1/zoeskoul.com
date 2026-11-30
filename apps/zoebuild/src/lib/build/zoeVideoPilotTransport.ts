/** Browser-safe video job receipt. Never expose provider identifiers or storage keys. */
import {isVideoFailureCode,type VideoFailureCode} from "./zoeVideoFailure";
import {isVideoImportStage,type VideoImportStage} from "./zoeVideoImportStage";
export const VIDEO_JOB_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export type VideoReceipt=Readonly<{id:string;state:"dispatching"|"pending"|"completed"|"failed"|"uncertain";assetId?:string;failureCode?:VideoFailureCode;videoImportStage?:VideoImportStage}>;
export function visibleVideoJob(job:{id:string;state:string;assetId:string;failureCode?:unknown;videoImportStage?:unknown}):VideoReceipt {
  const {id,state,assetId}=job;
  if(!VIDEO_JOB_ID.test(id)||!(["dispatching","pending","completed","failed","uncertain"] as string[]).includes(state)||assetId!==`asset_${id.replaceAll("-","")}`)throw Error("MEDIA_VIDEO_RECEIPT_INVALID");
  return {id,state:state as VideoReceipt["state"],...(state==="completed"?{assetId}:{}),
    ...(state==="failed"&&isVideoFailureCode(job.failureCode)?{failureCode:job.failureCode}:{}),
    ...((state==="pending"||state==="uncertain")&&isVideoImportStage(job.videoImportStage)?{videoImportStage:job.videoImportStage}:{})};
}
export function parseVideoPollCommand(value:unknown):string|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  return Object.keys(v).sort().join(",")==="jobId,kind"&&v.kind==="poll"&&typeof v.jobId==="string"&&VIDEO_JOB_ID.test(v.jobId)?v.jobId:null;
}
export function assertVideoMatchesRequest(job:{videoAspectRatio:string|null;videoDurationSeconds:number|null},metadata:{width:number;height:number;durationMs:number}){
  const {width,height,durationMs}=metadata;
  if(!((job.videoAspectRatio==="16:9"&&width===1280&&height===720)||(job.videoAspectRatio==="9:16"&&width===720&&height===1280))||
    (job.videoDurationSeconds!==5&&job.videoDurationSeconds!==10)||!Number.isSafeInteger(durationMs)||Math.abs(durationMs-job.videoDurationSeconds*1000)>1000)
    throw Error("MEDIA_VIDEO_REQUEST_OUTPUT_MISMATCH");
}
