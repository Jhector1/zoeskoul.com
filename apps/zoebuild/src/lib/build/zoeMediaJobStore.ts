import "server-only";
import {randomUUID} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {Prisma} from "@zoeskoul/db";
import {MediaGenerationError,mediaGenerationFingerprint,type MediaGenerationInput} from "./zoeMediaGeneration";
import {videoGenerationFingerprint,type VideoGenerationInput} from "./zoeVideoGenerationInput";
import {reserveAiCreditsInTransaction} from "@zoeskoul/platform-server/ai-credits/ledger";
import {reserveMeteredMediaOriginalInTransaction,requireMeteredMediaOriginalHold} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {assertQuickSupportActor,customerFundedSupportMediaEnabled,recordCustomerFundedSupportMedia,type QuickSupportActor} from "./quickSupport";
import {generationReservationKey,type GenerationFundingScope} from "./generationFundingIdentity";
import {mediaPricingShape,resolveReviewedMediaQuote,resolveReviewedImageSettlementQuote,resolveReviewedVideoSettlementQuote} from "./reviewedMediaPricing";
import {completeCreditMeteredImage} from "./creditMeteredImageCompletion";
import {completeCreditMeteredVideo} from "./creditMeteredVideoCompletion";
import {nextMediaJournalSlot} from "./zoeMediaJournal";
import type {VideoImportStage} from "./zoeVideoImportStage";
import type {VideoFailureCode} from "./zoeVideoFailure";
import {VIDEO_IMPORT_ATTEMPT_LIMIT,VIDEO_JOB_MAX_AGE_MS,VIDEO_POLL_INTERVAL_MS,VIDEO_POLL_LEASE_MS,VIDEO_POLL_LIMIT,VIDEO_POLL_RETRY_MS,
  type VideoJobPort,type VideoDispatchOutcome,type VideoPollLease,type VideoPollOutcome,type VideoJob} from "./zoeVideoJobLifecycle";

type Scope=Readonly<{ownerId:string;buildProjectId:string}>;
type Claim=Scope & Readonly<{id:string;providerId:string;modelId:string;fingerprint:string}> &
  ({kind:"image"}|{kind:"video";aspectRatio:"16:9"|"9:16";durationSeconds:5|10;resolution:"360p"|"720p"});
const conflict=()=>new MediaGenerationError("MEDIA_REQUEST_CONFLICT",409);
const missing=()=>new MediaGenerationError("BUILD_MEDIA_NOT_FOUND",404);
function active(scope:Scope){return {id:scope.buildProjectId,status:{not:"archived" as const},
  codeProject:{ownerId:scope.ownerId,archivedAt:null}};}
type MeteredClaim = Readonly<{quote:()=>ReturnType<typeof resolveReviewedMediaQuote>; fundingScope?:GenerationFundingScope; adminSupportByUserId?:string;customerSupportActor?:QuickSupportActor}>;
/** Internal composition only. A caller must first enforce authenticated plan,
 * project, provider readiness and spend authorization. Not registered in a
 * dispatch route until durable provider evidence and settlement are integrated.
 * Price and fingerprint are derived server-side, never supplied by a browser. */
export async function claimReviewedCreditMediaJob(input:Scope & Readonly<{
  modelId:string;request:MediaGenerationInput|VideoGenerationInput;fundingScope?:GenerationFundingScope;adminSupportByUserId?:string;customerSupportActor?:QuickSupportActor;
}>){
  const {request,modelId,ownerId,buildProjectId}=input;
  const common={ownerId,buildProjectId,id:request.requestId,modelId};
  if(request.kind==="image")return claimMediaJob({...common,kind:"image",providerId:"openai",fingerprint:mediaGenerationFingerprint(request,modelId)},
    {quote:()=>{
      // Validate the exact settlement review before spending, including new
      // claims made by a previously resumed agent. Existing jobs bypass this
      // fresh quote callback and retain their original metering identity.
      const shape=mediaPricingShape(request,modelId),occurredAt=new Date();
      const quote=resolveReviewedMediaQuote(shape,occurredAt);
      resolveReviewedImageSettlementQuote({pricingVersionId:quote.pricingVersionId,shape,createdAt:occurredAt});
      return quote;
    },fundingScope:input.fundingScope,adminSupportByUserId:input.adminSupportByUserId,customerSupportActor:input.customerSupportActor});
  return claimMediaJob({...common,kind:"video",providerId:"gemini",fingerprint:videoGenerationFingerprint(request,modelId),aspectRatio:request.aspectRatio,durationSeconds:request.durationSeconds,resolution:request.resolution},
    {quote:()=>{
      const occurredAt=new Date();
      const quote=resolveReviewedMediaQuote(mediaPricingShape(request,modelId),occurredAt);
      resolveReviewedVideoSettlementQuote({pricingVersionId:quote.pricingVersionId,model:modelId,aspectRatio:request.aspectRatio,durationSeconds:request.durationSeconds,resolution:request.resolution,createdAt:occurredAt});
      return quote;
    },fundingScope:input.fundingScope,adminSupportByUserId:input.adminSupportByUserId,customerSupportActor:input.customerSupportActor});
}

async function claimMediaJob(input:Claim,metered:MeteredClaim){
  return prisma.$transaction(async tx=>{
    if(!await tx.buildProject.findFirst({where:active(input),select:{id:true}}))throw missing();
    if(metered.customerSupportActor){
      const actor=metered.customerSupportActor;
      if(!customerFundedSupportMediaEnabled()||metered.adminSupportByUserId||metered.fundingScope==="admin_support"||actor.targetId!==input.ownerId||!actor.sessionHash)
        throw new MediaGenerationError("BUILD_FORBIDDEN",403);
      await assertQuickSupportActor(tx,actor);
    }
    const existing=await tx.buildMediaGenerationJob.findUnique({where:{id:input.id}});
    const funding="credit-metered";
    const reservationScope=metered.adminSupportByUserId?("admin_support" as const):metered.fundingScope;
    if(existing){
      if(existing.funding!==funding || existing.ownerId!==input.ownerId || existing.buildProjectId!==input.buildProjectId ||
        existing.kind!==input.kind || existing.providerId!==input.providerId || existing.modelId!==input.modelId ||
        existing.requestSha256!==input.fingerprint || (input.kind==="video" && existing.videoResolution!==input.resolution))throw conflict();
      {
        const key=generationReservationKey(input.ownerId,`zb:media:${input.id}`,reservationScope);
        const reservation=await tx.aiCreditReservation.findUnique({where:{idempotencyKey:key}});
        if(!reservation || reservation.id!==existing.creditReservationId || reservation.userId!==input.ownerId)throw conflict();
        await requireMeteredMediaOriginalHold(tx,{ownerId:input.ownerId,jobId:existing.id,completed:existing.state==="completed"});
      }
      return {fresh:false,job:existing};
    }
    // Existing jobs remain readable even if a price review expires. Only a new claim needs a current quote.
    const quote=metered.quote();
    if(input.kind==="video" && await tx.buildMediaGenerationJob.findFirst({where:{ownerId:input.ownerId,kind:"video",funding:"credit-metered",
      state:{in:["dispatching","pending"]}},select:{id:true}}))throw new MediaGenerationError("MEDIA_VIDEO_ACTIVE_JOB",409);
    const utcDay=new Date().toISOString().slice(0,10);
    const slots=await tx.buildMediaGenerationJob.findMany({where:{ownerId:input.ownerId,utcDay},select:{dailySlot:true,kind:true}});
    const dailySlot=nextMediaJournalSlot(slots);
    const hold=await reserveAiCreditsInTransaction(tx,{
      userId:input.ownerId,idempotencyKey:generationReservationKey(input.ownerId,`zb:media:${input.id}`,reservationScope),
      maximumUnits:quote.maximumUnits,pricingVersionId:quote.pricingVersionId,
      conversion:quote.conversion,fundingScope:reservationScope,
      ...(metered.adminSupportByUserId?{adminSupportByUserId:metered.adminSupportByUserId}:{}),
    });
    // An old/unbound hold never authorizes a second provider dispatch.
    if(!hold.created || hold.status!=="reserved")throw conflict();
    {
      const storage=await reserveMeteredMediaOriginalInTransaction(tx,{ownerId:input.ownerId,jobId:input.id,...(metered.adminSupportByUserId?{admitBeyondCapacity:true}:{})});
      if(storage.kind==="capacity_required")throw new MediaGenerationError("MEDIA_STORAGE_CAPACITY_REQUIRED",409);
      if(storage.kind!=="reserved")throw conflict();
    }
    if(metered.customerSupportActor)await recordCustomerFundedSupportMedia(tx,metered.customerSupportActor,{kind:input.kind,jobId:input.id,reservationId:hold.id});
    const job=await tx.buildMediaGenerationJob.create({data:{id:input.id,ownerId:input.ownerId,
      buildProjectId:input.buildProjectId,kind:input.kind,providerId:input.providerId,modelId:input.modelId,
      requestSha256:input.fingerprint,assetId:`asset_${input.id.replaceAll("-","")}`,state:"dispatching",
      funding,utcDay,dailySlot,creditReservationId:hold.id,...(input.kind==="video"?{videoAspectRatio:input.aspectRatio,videoDurationSeconds:input.durationSeconds,videoResolution:input.resolution}:{})}});
    return {fresh:true,job};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
/** No route or worker is registered here. Callers MUST authorize pilot owner,
 * local database, same-origin writes and current AI entitlement before use. */
/** Server-internal only: caller authorizes entitlement, spend, reference and
 * provider readiness. Existing claim remains the exclusive dispatch gate. */
export function createCreditMeteredImageJobPort(input:Scope & Readonly<{
  modelId:string;request:MediaGenerationInput;fundingScope?:GenerationFundingScope;adminSupportByUserId?:string;customerSupportActor?:QuickSupportActor;
}>){
  return {
    claim:()=>claimReviewedCreditMediaJob(input),
    completeWithEvidence:(job:Parameters<typeof completeCreditMeteredImage>[1],result:Parameters<typeof completeCreditMeteredImage>[2])=>completeCreditMeteredImage(input,job,result),
    async finish(id:string,state:"completed"|"uncertain"){
      if(state!=="uncertain"||id!==input.request.requestId)throw Error("MEDIA_CREDIT_SETTLEMENT_REQUIRED");
      const updated=await prisma.buildMediaGenerationJob.updateMany({where:{id,ownerId:input.ownerId,
        buildProjectId:input.buildProjectId,providerId:"openai",modelId:input.modelId,kind:"image",funding:"credit-metered",
        requestSha256:mediaGenerationFingerprint(input.request,input.modelId),state:"dispatching"},data:{state:"uncertain"}});
      if(updated.count!==1)throw conflict();
    },
  };
}
type VideoClaim=Extract<Claim,{kind:"video"}>;
type VideoScope=Scope & Readonly<{providerId:string;modelId:string}>;
/** Trusted internal dispatch port. Public routes must independently authorize
 * spend and provider readiness; the reviewed price registry still gates claim. */
export function createCreditMeteredVideoJobPort(input:Scope & Readonly<{
  modelId:string;request:VideoGenerationInput;fundingScope?:GenerationFundingScope;adminSupportByUserId?:string;customerSupportActor?:QuickSupportActor;
}>):VideoJobPort {
  const {request,modelId,ownerId,buildProjectId}=input;
  const binding:VideoClaim={ownerId,buildProjectId,id:request.requestId,kind:"video",providerId:"gemini",modelId,
    fingerprint:videoGenerationFingerprint(request,modelId),aspectRatio:request.aspectRatio,durationSeconds:request.durationSeconds,resolution:request.resolution};
  return {...createCreditMeteredVideoPollPort(binding),claim:()=>claimReviewedCreditMediaJob(input),
    saveDispatch:(job,outcome)=>saveVideoDispatch(binding,job,outcome)};
}
async function saveVideoDispatch(input:VideoClaim,job:VideoJob,outcome:VideoDispatchOutcome){
  const funding="credit-metered";
  const scope={ownerId:input.ownerId,buildProjectId:input.buildProjectId};
  const where={...scope,id:job.id,kind:"video",providerId:input.providerId,modelId:input.modelId,funding,requestSha256:input.fingerprint,videoResolution:input.resolution};
  if(job.id!==input.id)throw conflict();
  const port=createVideoPollPort(input);
  await port.read(job.id);
  const updated=await prisma.buildMediaGenerationJob.updateMany({where:{...where,state:"dispatching",providerJobId:null},data:{
    state:outcome.state,failureCode:outcome.state==="failed"?outcome.failureCode:null,
    ...(outcome.state==="pending"?{providerJobId:outcome.providerJobId,nextPollAt:new Date(Date.now()+VIDEO_POLL_INTERVAL_MS)}:
      outcome.state==="failed"&&outcome.providerJobId?{providerJobId:outcome.providerJobId}:{})}});
  if(updated.count!==1)throw conflict();return port.read(job.id);
}
/** Server-internal only; no route or worker may select this from user input. */
export function createCreditMeteredVideoPollPort(input:VideoScope){
  return {...createVideoPollPort(input),completeWithEvidence:(lease:VideoPollLease,result:Parameters<typeof completeCreditMeteredVideo>[2])=>completeCreditMeteredVideo(input,lease,result)};
}
function createVideoPollPort(input:VideoScope):Pick<VideoJobPort,"read"|"acquirePoll"|"finishPoll"|"markImportStage"> {
  const scope={ownerId:input.ownerId,buildProjectId:input.buildProjectId};
  const where=(id:string)=>({...scope,id,kind:"video",providerId:input.providerId,modelId:input.modelId,funding:"credit-metered"});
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
      if(outcome==="completed")throw Error("MEDIA_CREDIT_SETTLEMENT_REQUIRED");
      await read(lease.job.id);
      const waiting=outcome==="pending"||outcome==="retry";
      const updated=await prisma.buildMediaGenerationJob.updateMany({where:{...where(lease.job.id),state:"pending",pollLeaseId:lease.leaseId,pollLeaseUntil:{gt:new Date()}},data:{
        state:waiting?"pending":outcome,pollLeaseId:null,pollLeaseUntil:null,
        ...(outcome==="failed"?{videoImportStage:null}:{}),
        failureCode:outcome==="failed"?(failureCode??"provider_failed"):null,
        nextPollAt:waiting?new Date(Date.now()+(outcome==="retry"?VIDEO_POLL_RETRY_MS:VIDEO_POLL_INTERVAL_MS)):null}});
      if(updated.count!==1)throw conflict();return read(lease.job.id);
    },
  };
}
