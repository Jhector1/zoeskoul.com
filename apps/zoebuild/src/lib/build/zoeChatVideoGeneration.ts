import {privateMediaPath} from "../../components/builder/projectMediaClient";
import {VIDEO_JOB_ID,visibleVideoJob,type VideoReceipt} from "./zoeVideoTransport";
import {isVideoImportStage} from "./zoeVideoImportStage";
import {isVideoFailureCode} from "./zoeVideoFailure";
import {AI_VIDEO_CREDIT_SHORTAGE_MESSAGE,AI_VIDEO_PLAN_MESSAGE} from "./zoeAiBillingAction";
import type {ZoeVideoIntent} from "./zoeSemanticIntent";

export function zoeVideoChatReceipt(id:string):string {
  if(!VIDEO_JOB_ID.test(id))throw Error("Invalid video request identity.");
  return `Video generation requested.\n\nJob: ${id}\n\nApplication source is unchanged.`;
}
export function readZoeVideoChatReceipt(role:string,text:string,projectId:string){
  if(role!=="assistant")return null;
  const match=/^Video generation requested\.\n\nJob: ([a-f0-9-]{36})\n\nApplication source is unchanged\.$/.exec(text);
  if(!match||match[0]!==text||!VIDEO_JOB_ID.test(match[1]!))return null;
  try{return {jobId:match[1]!,endpoint:privateMediaPath(projectId)+"/video",displayText:"Video generation requested.\n\nApplication source is unchanged."};}catch{return null;}
}
const REJECTION_CODES=["MEDIA_VIDEO_DAILY_LIMIT","MEDIA_VIDEO_ACTIVE_JOB","INSUFFICIENT_CREDITS","MEDIA_BILLING_PRICE_NOT_REVIEWED","BUILDER_V1_FEATURE_NOT_INCLUDED"] as const;
export type VideoRejectionCode=typeof REJECTION_CODES[number];
const LEGACY_DAILY_MESSAGE="The daily video generation limit has been reached. No new generation was started. Try a new request after the next UTC day begins.";
const isRejectionCode=(value:unknown):value is VideoRejectionCode=>typeof value==="string"&&(REJECTION_CODES as readonly string[]).includes(value);
const quotaRejection=(code:VideoRejectionCode)=>code==="MEDIA_VIDEO_DAILY_LIMIT";
const rejectionStatus=(code:VideoRejectionCode)=>code==="MEDIA_VIDEO_ACTIVE_JOB"?409:code==="INSUFFICIENT_CREDITS"?402:code==="MEDIA_BILLING_PRICE_NOT_REVIEWED"?503:code==="BUILDER_V1_FEATURE_NOT_INCLUDED"?403:429;
const validRetryAt=(value:unknown):value is string=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
export type VideoChatRejection=Readonly<{jobId:string;code:VideoRejectionCode;retryAt?:string}>;
export function videoChatRejectionMessage(rejection:VideoChatRejection):string {
  if(rejection.code==="BUILDER_V1_FEATURE_NOT_INCLUDED")return AI_VIDEO_PLAN_MESSAGE;
  if(rejection.code==="INSUFFICIENT_CREDITS")return AI_VIDEO_CREDIT_SHORTAGE_MESSAGE;
  if(rejection.code==="MEDIA_BILLING_PRICE_NOT_REVIEWED")return "Video generation is awaiting reviewed pricing. No new video generation was started.";
  if(rejection.code==="MEDIA_VIDEO_ACTIVE_JOB")return "Another video generation is still active. No new video generation was started. Check the existing generation before submitting a new request. Your website is unchanged.";
  const limit=rejection.code==="MEDIA_VIDEO_DAILY_LIMIT"?"The daily video generation limit has been reached.":"The shared daily media generation limit has been reached.";
  const next=rejection.retryAt?`Submit a new request after ${new Date(rejection.retryAt).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"})} (local time), subject to the current limits.`:"Submit a new request after the next UTC day begins, subject to the current limits.";
  return `${limit} No new generation was started. ${next} Your website is unchanged.`;
}
/** Only exact claim-level rejections prove this attempt did not acquire a new job. */
export class ZoeVideoDispatchRejected extends Error {
  constructor(readonly rejection:VideoChatRejection){super(videoChatRejectionMessage(rejection));this.name="ZoeVideoDispatchRejected";}
}
export function zoeVideoChatRejectionReceipt(rejection:VideoChatRejection):string {
  if(!VIDEO_JOB_ID.test(rejection.jobId)||!isRejectionCode(rejection.code)||
    (rejection.retryAt!==undefined&&(!validRetryAt(rejection.retryAt)||!quotaRejection(rejection.code))))throw Error("Invalid video rejection.");
  return `Video generation not started.\n\nJob: ${rejection.jobId}\n\nReason: ${rejection.code}${rejection.retryAt?`\n\nRetry after: ${rejection.retryAt}`:""}\n\nApplication source is unchanged.`;
}
export function readZoeVideoChatRejection(role:string,text:string):VideoChatRejection|null {
  if(role!=="assistant")return null;
  const match=/^Video generation not started\.\n\nJob: ([a-f0-9-]{36})\n\nReason: ([A-Z_]+)(?:\n\nRetry after: ([^\n]+))?\n\nApplication source is unchanged\.$/.exec(text);
  if(!match||match[0]!==text||!VIDEO_JOB_ID.test(match[1]!)||!isRejectionCode(match[2])||
    (match[3]!==undefined&&(!validRetryAt(match[3])||!quotaRejection(match[2]))))return null;
  return {jobId:match[1]!,code:match[2],...(match[3]?{retryAt:match[3]}:{})};
}
type VideoChatTurn=Readonly<{role:string;text:string;savedVersion?:number|null}>;
/** History is append-only. Recognize the old daily-limit text only when it is
 * directly adjacent to its receipt in the same saved-version conversation. */
export function videoChatRejectionAt(turns:readonly VideoChatTurn[],index:number,projectId:string):VideoChatRejection|null {
  const turn=turns[index];if(!turn)return null;
  const explicit=readZoeVideoChatRejection(turn.role,turn.text);if(explicit)return explicit;
  const previous=turns[index-1];
  if(turn.role!=="assistant"||turn.text!==LEGACY_DAILY_MESSAGE||!previous||previous.savedVersion!==turn.savedVersion)return null;
  const receipt=readZoeVideoChatReceipt(previous.role,previous.text,projectId);
  return receipt?{jobId:receipt.jobId,code:"MEDIA_VIDEO_DAILY_LIMIT"}:null;
}
/** Only a later rejection of this exact logical ID suppresses its polling card. */
export function isZoeVideoChatReceiptRejected(turns:readonly VideoChatTurn[],index:number,projectId:string):boolean {
  const turn=turns[index];if(!turn)return false;
  const receipt=readZoeVideoChatReceipt(turn.role,turn.text,projectId);if(!receipt)return false;
  return turns.some((_,later)=>later>index&&videoChatRejectionAt(turns,later,projectId)?.jobId===receipt.jobId);
}
export function readZoeVideoResponse(value:unknown,id:string):VideoReceipt {
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid video response.");
  const v=value as {ok?:unknown;job?:Record<string,unknown>};
  const job=v.job;
  if(v.ok!==true||!job||job.id!==id||typeof job.state!=="string"||
    (job.state==="completed"?job.assetId!==`asset_${id.replaceAll("-","")}`:job.assetId!==undefined)||
    (job.failureCode!==undefined&&(job.state!=="failed"||!isVideoFailureCode(job.failureCode)))||
    (job.videoImportStage!==undefined&&((job.state!=="pending"&&job.state!=="uncertain")||!isVideoImportStage(job.videoImportStage))))throw Error("Invalid video response.");
  return visibleVideoJob({id,state:job.state,assetId:`asset_${id.replaceAll("-","")}`,failureCode:job.failureCode,videoImportStage:job.videoImportStage});
}
export async function requestZoeChatVideo(input:{projectId:string;requestId:string;video:ZoeVideoIntent;signal:AbortSignal},transport:typeof fetch=fetch):Promise<VideoReceipt>{
  const {projectId,requestId,video,signal}=input;
  if(!VIDEO_JOB_ID.test(requestId)||!video||typeof video.prompt!=="string"||!video.prompt.trim()||video.prompt.length>4000||
    (video.aspectRatio!=="16:9"&&video.aspectRatio!=="9:16")||(video.durationSeconds!==5&&video.durationSeconds!==10)||
    (video.resolution!==undefined&&video.resolution!=="360p"&&video.resolution!=="720p")||
    (video.referenceAssetId!==undefined&&!/^asset_[a-f0-9]{32}$/.test(video.referenceAssetId)))throw Error("Invalid video request. No video was sent.");
  signal.throwIfAborted();
  let response:Response;
  try { response=await transport(privateMediaPath(projectId)+"/video",{method:"POST",credentials:"same-origin",signal,
    headers:{"Content-Type":"application/json"},body:JSON.stringify({requestId,kind:"video",prompt:video.prompt,aspectRatio:video.aspectRatio,durationSeconds:video.durationSeconds,resolution:video.resolution??"720p",...(video.referenceAssetId?{referenceAssetId:video.referenceAssetId}:{})})}); } catch {
    signal.throwIfAborted();throw Error("Video dispatch was not confirmed. Check the generation card; do not start another paid request automatically.");
  }
  const body=await response.json().catch(()=>null);
  signal.throwIfAborted();
  if(!response.ok){
    if(body?.ok===false&&isRejectionCode(body.code)&&
      response.status===rejectionStatus(body.code)){
      const retryAt=quotaRejection(body.code)&&validRetryAt(body.retryAt)?body.retryAt:undefined;
      throw new ZoeVideoDispatchRejected({jobId:requestId,code:body.code,...(retryAt?{retryAt}:{})});
    }
    if(response.status===429)throw Error("Video request limited. Check the generation card before retrying.");
    if(response.status===404&&body?.code==="MEDIA_GENERATION_DISABLED")throw Error("Video generation is not enabled for this account.");
    throw Error("Video dispatch was not confirmed. Check the generation card; do not start another paid request automatically.");
  }
  return readZoeVideoResponse(body,requestId);
}
/** A denied or unavailable status is not proof that the durable job never existed.
 * Pause automatic polling; an explicit user action can read the same ID again. */
export class ZoeVideoStatusPaused extends Error {
  constructor(readonly status:number, readonly pilotDisabled:boolean){
    super(pilotDisabled?"Video status is not enabled for this account. Check again after access is restored.":"Video status is unavailable or access was denied. Check again to recover the same job; no new generation will be started.");
    this.name="ZoeVideoStatusPaused";
  }
}
/** Only an already known pending job can be advanced. This never dispatches a new video. */
export async function readOrAdvanceZoeVideo(input:{projectId:string;jobId:string;advance:boolean;signal:AbortSignal},transport:typeof fetch=fetch):Promise<VideoReceipt>{
  if(!VIDEO_JOB_ID.test(input.jobId))throw Error("Invalid video job.");
  const endpoint=privateMediaPath(input.projectId)+"/video";
  input.signal.throwIfAborted();
  const response=await transport(input.advance?endpoint:`${endpoint}?jobId=${encodeURIComponent(input.jobId)}`,{
    method:input.advance?"POST":"GET",credentials:"same-origin",cache:"no-store",signal:input.signal,
    ...(input.advance?{headers:{"Content-Type":"application/json"},body:JSON.stringify({kind:"poll",jobId:input.jobId})}:{})});
  if(!response.ok){
    input.signal.throwIfAborted();
    if(response.status===401||response.status===403||response.status===404){
      const body=response.status===404?await response.json().catch(()=>null):null;
      input.signal.throwIfAborted();
      throw new ZoeVideoStatusPaused(response.status,response.status===404&&body?.ok===false&&body.code==="MEDIA_GENERATION_DISABLED");
    }
    throw Error("Video status unavailable. Check again to recover the same request.");
  }
  const result=readZoeVideoResponse(await response.json(),input.jobId);
  input.signal.throwIfAborted();return result;
}
