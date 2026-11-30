import "server-only";
import {randomUUID} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {Prisma} from "@zoeskoul/db";
import {MediaPilotError} from "./zoeMediaImagePilot";
import {chooseMediaPilotSlot,readMediaPilotLimits} from "./zoeMediaPilotQuota";
import type {VideoImportStage} from "./zoeVideoImportStage";
import type {VideoFailureCode} from "./zoeVideoFailure";
import {VIDEO_IMPORT_ATTEMPT_LIMIT,VIDEO_JOB_MAX_AGE_MS,VIDEO_POLL_INTERVAL_MS,VIDEO_POLL_LEASE_MS,VIDEO_POLL_LIMIT,VIDEO_POLL_RETRY_MS,
  type VideoJobPort,type VideoDispatchOutcome,type VideoPollLease,type VideoPollOutcome,type VideoJob} from "./zoeVideoJobLifecycle";

type Scope=Readonly<{ownerId:string;buildProjectId:string}>;
type Claim=Scope & Readonly<{id:string;providerId:string;modelId:string;fingerprint:string}> &
  ({kind:"image"}|{kind:"video";aspectRatio:"16:9"|"9:16";durationSeconds:5|10});
const conflict=()=>new MediaPilotError("MEDIA_PILOT_REQUEST_CONFLICT",409);
const missing=()=>new MediaPilotError("BUILD_MEDIA_NOT_FOUND",404);
function active(scope:Scope){return {id:scope.buildProjectId,status:{not:"archived" as const},
  codeProject:{ownerId:scope.ownerId,archivedAt:null}};}
/** Shared serializable daily quota and dispatch identity for images and video.
 * Invoke only after the existing local, owner and entitlement gates. */
export async function claimMediaPilotJob(input:Claim){
  return prisma.$transaction(async tx=>{
    if(!await tx.buildProject.findFirst({where:active(input),select:{id:true}}))throw missing();
    const existing=await tx.buildMediaGenerationJob.findUnique({where:{id:input.id}});
    if(existing){
      if(existing.ownerId!==input.ownerId || existing.buildProjectId!==input.buildProjectId ||
        existing.kind!==input.kind || existing.providerId!==input.providerId || existing.modelId!==input.modelId ||
        existing.requestSha256!==input.fingerprint)throw conflict();
      return {fresh:false,job:existing};
    }
    if(input.kind==="video" && await tx.buildMediaGenerationJob.findFirst({where:{ownerId:input.ownerId,kind:"video",
      state:{in:["dispatching","pending"]}},select:{id:true}}))throw new MediaPilotError("MEDIA_VIDEO_ACTIVE_JOB",409);
    const utcDay=new Date().toISOString().slice(0,10);
    const slots=await tx.buildMediaGenerationJob.findMany({where:{ownerId:input.ownerId,utcDay},select:{dailySlot:true,kind:true}});
    const retryAt=new Date(Date.parse(utcDay+"T00:00:00.000Z")+86_400_000).toISOString();
    let limits:ReturnType<typeof readMediaPilotLimits>;
    try{limits=readMediaPilotLimits(process.env);}catch{throw new MediaPilotError("MEDIA_PILOT_QUOTA_CONFIG_INVALID",503);}
    const decision=chooseMediaPilotSlot(slots,input.kind,limits);
    if("code" in decision)throw new MediaPilotError(decision.code,429,retryAt);
    const {dailySlot}=decision;
    const job=await tx.buildMediaGenerationJob.create({data:{id:input.id,ownerId:input.ownerId,
      buildProjectId:input.buildProjectId,kind:input.kind,providerId:input.providerId,modelId:input.modelId,
      requestSha256:input.fingerprint,assetId:`asset_${input.id.replaceAll("-","")}`,state:"dispatching",
      funding:"operator-pilot",utcDay,dailySlot,...(input.kind==="video"?{videoAspectRatio:input.aspectRatio,videoDurationSeconds:input.durationSeconds}:{})}});
    return {fresh:true,job};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
/** No route or worker is registered here. Callers MUST authorize pilot owner,
 * local database, same-origin writes and current AI entitlement before use. */
type VideoClaim=Extract<Claim,{kind:"video"}>;
type VideoScope=Scope & Readonly<{providerId:string;modelId:string}>;
export function createVideoPilotJobPort(input:VideoClaim):VideoJobPort {
  return {...createVideoPilotPollPort(input),claim:()=>claimMediaPilotJob(input),
    saveDispatch:async(job:VideoJob,outcome:VideoDispatchOutcome)=>saveVideoDispatch(input,job,outcome)};
}
async function saveVideoDispatch(input:VideoClaim,job:VideoJob,outcome:VideoDispatchOutcome){
  const scope={ownerId:input.ownerId,buildProjectId:input.buildProjectId};
  const where={...scope,id:job.id,kind:"video",providerId:input.providerId,modelId:input.modelId};
  if(job.id!==input.id)throw conflict();
  const port=createVideoPilotPollPort(input);
  await port.read(job.id);
  const updated=await prisma.buildMediaGenerationJob.updateMany({where:{...where,state:"dispatching",providerJobId:null},data:{
    state:outcome.state,failureCode:outcome.state==="failed"?outcome.failureCode:null,
    ...(outcome.state==="pending"?{providerJobId:outcome.providerJobId,nextPollAt:new Date(Date.now()+VIDEO_POLL_INTERVAL_MS)}:
      outcome.state==="failed"&&outcome.providerJobId?{providerJobId:outcome.providerJobId}:{})}});
  if(updated.count!==1)throw conflict();return port.read(job.id);
}
export function createVideoPilotPollPort(input:VideoScope):Pick<VideoJobPort,"read"|"acquirePoll"|"finishPoll"|"markImportStage"> {
  const scope={ownerId:input.ownerId,buildProjectId:input.buildProjectId};
  const where=(id:string)=>({...scope,id,kind:"video",providerId:input.providerId,modelId:input.modelId});
  async function read(id:string){
    if(!await prisma.buildProject.findFirst({where:active(scope),select:{id:true}}))throw missing();
    const row=await prisma.buildMediaGenerationJob.findFirst({where:where(id)});
    if(!row)throw missing();return row;
  }
  return {
    read,
    async acquirePoll(id:string){
      const job=await read(id);const now=new Date();
      if(job.state!=="pending" || !job.nextPollAt || job.nextPollAt>now || (job.pollLeaseUntil && job.pollLeaseUntil>now))return null;
      const available={...where(id),state:"pending",nextPollAt:{lte:now},OR:[{pollLeaseUntil:null},{pollLeaseUntil:{lte:now}}]};
      if(job.videoImportStage==="validation_blocked" || job.videoImportAttempts>=VIDEO_IMPORT_ATTEMPT_LIMIT || job.pollAttempts>=VIDEO_POLL_LIMIT || now.getTime()-job.createdAt.getTime()>=VIDEO_JOB_MAX_AGE_MS){
        await prisma.buildMediaGenerationJob.updateMany({where:available,data:{state:"uncertain",nextPollAt:null,pollLeaseId:null,pollLeaseUntil:null}});return null;
      }
      const leaseId=randomUUID();
      const updated=await prisma.buildMediaGenerationJob.updateMany({where:{...available,pollAttempts:{lt:VIDEO_POLL_LIMIT},videoImportAttempts:job.videoImportAttempts},data:{
        pollLeaseId:leaseId,pollLeaseUntil:new Date(now.getTime()+VIDEO_POLL_LEASE_MS),pollAttempts:{increment:1},
        ...(job.videoImportStage?{videoImportAttempts:{increment:1}}:{})}});
      if(updated.count!==1)return null;
      const leased=await read(id);if(leased.pollLeaseId!==leaseId)throw conflict();return {job:leased,leaseId};
    },
    async markImportStage(lease:VideoPollLease,stage:VideoImportStage){
      const current=await read(lease.job.id);
      const updated=await prisma.buildMediaGenerationJob.updateMany({where:{...where(lease.job.id),state:"pending",pollLeaseId:lease.leaseId,pollLeaseUntil:{gt:new Date()},videoImportAttempts:current.videoImportAttempts},data:{videoImportStage:stage,
        ...(current.videoImportAttempts===0?{videoImportAttempts:1}:{})}});
      if(updated.count!==1)throw conflict();
    },
    async finishPoll(lease:VideoPollLease,outcome:VideoPollOutcome,failureCode?:VideoFailureCode){
      await read(lease.job.id);
      const waiting=outcome==="pending"||outcome==="retry";
      const updated=await prisma.buildMediaGenerationJob.updateMany({where:{...where(lease.job.id),state:"pending",pollLeaseId:lease.leaseId,pollLeaseUntil:{gt:new Date()}},data:{
        state:waiting?"pending":outcome,pollLeaseId:null,pollLeaseUntil:null,
        ...(outcome==="completed"||outcome==="failed"?{videoImportStage:null}:{}),
        failureCode:outcome==="failed"?(failureCode??"provider_failed"):null,
        nextPollAt:waiting?new Date(Date.now()+(outcome==="retry"?VIDEO_POLL_RETRY_MS:VIDEO_POLL_INTERVAL_MS)):null}});
      if(updated.count!==1)throw conflict();return read(lease.job.id);
    },
  };
}
