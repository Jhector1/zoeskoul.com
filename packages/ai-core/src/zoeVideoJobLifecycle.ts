import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application";
/** Durable video lifecycle. The server-owned port is the only authority for
 * claims, provider IDs, poll leases and immutable asset commits. No browser
 * or model-supplied provider job ID is accepted by this module. */
import type {ZoeMediaProviderResult} from "./zoeMediaGenerationProvider";
import {isVideoFailureCode,type VideoFailureCode} from "./zoeVideoFailure";

import type {VideoImportStage} from "./zoeVideoImportStage";

export class VideoImportValidationError extends Error {}
export const VIDEO_POLL_LIMIT=60;
export const VIDEO_IMPORT_ATTEMPT_LIMIT=3;
export const VIDEO_POLL_LEASE_MS=180_000;
export const VIDEO_POLL_INTERVAL_MS=15_000;
export const VIDEO_POLL_RETRY_MS=30_000;
export const VIDEO_JOB_MAX_AGE_MS=24*60*60*1000;
export type VideoJobState="dispatching"|"pending"|"completed"|"failed"|"uncertain";
export type VideoJob=Readonly<{id:string;assetId:string;state:string;providerJobId:string|null;
  videoAspectRatio:string|null;videoDurationSeconds:number|null;videoResolution:string|null;pollAttempts:number;failureCode?:string|null;videoImportStage?:string|null;videoImportAttempts?:number}>;
export type VideoDispatchOutcome=Readonly<{state:"pending";providerJobId:string}>|Readonly<{state:"failed";failureCode:VideoFailureCode;providerJobId?:string}>|Readonly<{state:"uncertain"}>;
export type VideoPollOutcome="pending"|"retry"|"completed"|"failed"|"uncertain";
export type VideoPollLease=Readonly<{job:VideoJob;leaseId:string}>;
export interface VideoJobPort {
  claim():Promise<{fresh:boolean;job:VideoJob}>;
  saveDispatch(job:VideoJob,outcome:VideoDispatchOutcome):Promise<VideoJob>;
  acquirePoll(id:string):Promise<VideoPollLease|null>;
  read(id:string):Promise<VideoJob>;
  markImportStage?(lease:VideoPollLease,stage:VideoImportStage):Promise<void>;
  completeWithEvidence?(lease:VideoPollLease,result:Extract<ZoeMediaProviderResult,{state:"completed"}>):Promise<VideoJob>;
  finishPoll(lease:VideoPollLease,outcome:VideoPollOutcome,failureCode?:VideoFailureCode):Promise<VideoJob>;
}
const validProviderId=(id:unknown):id is string=>typeof id==="string" && /^v1_[A-Za-z0-9_-]{1,197}$/.test(id);
/** A failed claim or lost database acknowledgment never authorizes redispatch. */
export async function startDurableVideoJob(port:Pick<VideoJobPort,"claim"|"saveDispatch">,
  generate:()=>Promise<ZoeMediaProviderResult>):Promise<VideoJob> {
  const {fresh,job}=await port.claim();
  if(!fresh)return job;
  let outcome:VideoDispatchOutcome;
  try {
    const result=await generate();
    if(result.state==="pending" && validProviderId(result.providerJobId))outcome={state:"pending",providerJobId:result.providerJobId};
    else if(result.state==="failed")outcome={state:"failed",failureCode:isVideoFailureCode(result.reason)?result.reason:"provider_failed",
      ...(validProviderId(result.providerJobId)?{providerJobId:result.providerJobId}:{})};
    else outcome={state:"uncertain"};
  }catch{outcome={state:"uncertain"};}
  // Do not catch a failed transition and overwrite it with another state.
  return port.saveDispatch(job,outcome);
}
/** Polls are safe to repeat under a new durable lease. Ingest MUST validate
 * the actual video, use the exact asset ID and be immutable/idempotent. */
export async function advanceDurableVideoJob(port:Pick<VideoJobPort,"acquirePoll"|"read"|"finishPoll"|"markImportStage"|"completeWithEvidence">,
  id:string, poll:(providerJobId:string,onCompleted?:()=>Promise<void>,leaseId?:string)=>Promise<ZoeMediaProviderResult>,
  ingest:(lease:VideoPollLease,bytes:Uint8Array,onValidated?:()=>Promise<void>)=>Promise<void>):Promise<VideoJob> {
  const lease=await port.acquirePoll(id);
  if(!lease)return port.read(id);
  const {job}=lease;
  let outcome:VideoPollOutcome="retry";
  let failureCode:VideoFailureCode|undefined;
  let completed:Extract<ZoeMediaProviderResult,{state:"completed"}>|undefined;
  let stage:VideoImportStage|undefined;
  const mark=async(next:VideoImportStage)=>{await port.markImportStage?.(lease,next);stage=next;};
  if(!validProviderId(job.providerJobId))outcome="uncertain";
  else try {
    const result=port.markImportStage?await poll(job.providerJobId,()=>mark("downloading"),lease.leaseId):await poll(job.providerJobId);
    if(result.state==="pending")outcome=result.providerJobId===job.providerJobId&&!job.videoImportStage?"pending":"uncertain";
    else if(result.state==="failed"){
      if(result.providerJobId!==undefined && result.providerJobId!==job.providerJobId)outcome="uncertain";
      else {outcome="failed";failureCode=isVideoFailureCode(result.reason)?result.reason:"provider_failed";}
    }
    else if(result.media.mimeType!=="video/mp4" || !(result.media.bytes instanceof Uint8Array) ||
      result.media.bytes.length===0 || result.media.bytes.length>ZOEBUILD_MEDIA_LIMITS.generatedVideoBytes)outcome="uncertain";
    else {
      await mark("validating");
      if(port.markImportStage)await ingest(lease,result.media.bytes,()=>mark("saving"));
      else await ingest(lease,result.media.bytes);
      completed=result;outcome="completed";
    }
  }catch(error){
    // Deterministic media rejection needs a correction, not repeated downloads.
    if(error instanceof VideoImportValidationError){await mark("validation_blocked");outcome="uncertain";}
    else if(stage==="downloading")await mark("download_retry");
    else if(stage==="saving")await mark("save_retry");
    else if(!stage&&job.videoImportStage)await mark("download_retry");
    // Transient errors only retry reads/import, never start.
  }
  if((outcome==="retry"||outcome==="pending") && (job.pollAttempts>=VIDEO_POLL_LIMIT ||
    (job.videoImportAttempts??0)>=VIDEO_IMPORT_ATTEMPT_LIMIT))outcome="uncertain";
  // A credit-funded port completes through its atomic settlement boundary.
  // On a lost acknowledgement, retry only a poll after the lease expires.
  if(outcome==="completed"&&port.completeWithEvidence){
    if(!completed)throw Error("MEDIA_CREDIT_COMPLETION_EVIDENCE_INVALID");
    return port.completeWithEvidence(lease,completed);
  }
  return outcome==="failed"?port.finishPoll(lease,outcome,failureCode):port.finishPoll(lease,outcome);
}
