import "server-only";
import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application";
import {createHash} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {settleAiCreditsInTransaction} from "@zoeskoul/platform-server/ai-credits/ledger";
import {settleMeteredMediaOriginalInTransaction,requireMeteredMediaOriginalHold} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {resolveReviewedVideoSettlementQuote} from "./reviewedMediaPricing";
import {reviewGeminiVideoUsage} from "./geminiVideoUsageReview";
import type {ZoeMediaProviderResult} from "./zoeMediaGenerationProvider";
import type {VideoPollLease} from "./zoeVideoJobLifecycle";

type Scope=Readonly<{ownerId:string;buildProjectId:string;providerId:string;modelId:string}>;
type Completed=Extract<ZoeMediaProviderResult,{state:"completed"}>;
/** Server-only completion of an already ingested, credit-funded video under
 * its current durable poll lease. The result MUST be from the authenticated
 * provider poll, never from a browser or a recovered asset alone. The price
 * registry remains fail-closed until approved; no dispatch is enabled here. */
export async function completeCreditMeteredVideo(input:Scope,lease:VideoPollLease,result:Completed){
  const evidence=result.providerEvidence;
  if(input.providerId!=="gemini" || evidence?.provider!=="gemini" || evidence.model!==input.modelId ||
    !lease.job.providerJobId || evidence.responseId!==lease.job.providerJobId ||
    !/^v1_[A-Za-z0-9_-]{1,197}$/.test(evidence.responseId) || result.media.mimeType!=="video/mp4" ||
    !(result.media.bytes instanceof Uint8Array) || !result.media.bytes.length || result.media.bytes.length>ZOEBUILD_MEDIA_LIMITS.generatedVideoBytes)
    throw Error("MEDIA_CREDIT_COMPLETION_EVIDENCE_INVALID");
  const priced=reviewGeminiVideoUsage(input.modelId,result.usage);
  const sha256=createHash("sha256").update(result.media.bytes).digest("hex");
  return prisma.$transaction(async tx=>{
    const identity={id:lease.job.id,ownerId:input.ownerId,buildProjectId:input.buildProjectId,
      providerId:input.providerId,modelId:input.modelId,kind:"video",funding:"credit-metered",providerJobId:evidence.responseId};
    const job=await tx.buildMediaGenerationJob.findFirst({where:identity,include:{creditReservation:true}});
    if(!job || !job.creditReservation || job.creditReservation.userId!==input.ownerId || job.assetId!==lease.job.assetId)
      throw Error("MEDIA_CREDIT_COMPLETION_SCOPE_INVALID");
    if(!await tx.buildProject.findFirst({where:{id:input.buildProjectId,status:{not:"archived"},codeProject:{ownerId:input.ownerId,archivedAt:null}},select:{id:true}}))
      throw Error("MEDIA_CREDIT_COMPLETION_SCOPE_INVALID");
    const reservation=job.creditReservation;
    const quote=resolveReviewedVideoSettlementQuote({pricingVersionId:reservation.pricingVersionId,model:job.modelId,
      aspectRatio:job.videoAspectRatio,durationSeconds:job.videoDurationSeconds,resolution:job.videoResolution,createdAt:job.createdAt});
    if(reservation.maximumUnits.toString()!==quote.maximumUnits || reservation.conversionVersionId!==quote.conversion.versionId ||
      reservation.creditUnitsPerCredit.toString()!==quote.conversion.creditUnitsPerCredit ||
      reservation.creditValueUsdNano.toString()!==quote.conversion.creditValueUsdNano ||
      reservation.markupNumerator.toString()!==quote.conversion.markupNumerator ||
      reservation.markupDenominator.toString()!==quote.conversion.markupDenominator)
      throw Error("MEDIA_CREDIT_COMPLETION_PRICE_MISMATCH");
    if(BigInt(priced.costUsdNano)>BigInt(quote.maximumCostUsdNano))throw Error("MEDIA_CREDIT_COMPLETION_EXCEEDS_QUOTE");
    if(!await tx.buildMediaAsset.findFirst({where:{id:job.assetId,ownerId:job.ownerId,buildProjectId:job.buildProjectId,
      kind:"video",origin:"generated",visibility:"private",state:"ready",mimeType:"video/mp4",providerId:job.providerId,
      modelId:job.modelId,sha256,byteLength:result.media.bytes.length},select:{id:true}}))throw Error("MEDIA_CREDIT_COMPLETION_ASSET_REQUIRED");
    if(job.state==="completed"){
      if(reservation.status!=="settled" || reservation.actualCostUsdNano!==priced.costUsdNano)throw Error("MEDIA_CREDIT_COMPLETION_REPLAY_CONFLICT");
      await requireMeteredMediaOriginalHold(tx,{ownerId:job.ownerId,jobId:job.id,completed:true,actualBytes:BigInt(result.media.bytes.length)});
      return job;
    }
    if(job.state!=="pending" || job.pollLeaseId!==lease.leaseId || !job.pollLeaseUntil || job.pollLeaseUntil<=new Date() || reservation.status!=="reserved")
      throw Error("MEDIA_CREDIT_COMPLETION_LEASE_REQUIRED");
    await settleAiCreditsInTransaction(tx,{userId:job.ownerId,idempotencyKey:reservation.idempotencyKey,
      pricedUsage:{pricingVersionId:reservation.pricingVersionId,costUsdNano:priced.costUsdNano}});
    // If a lease expired or was replaced, abort the wallet changes as well.
    await settleMeteredMediaOriginalInTransaction(tx,{ownerId:job.ownerId,jobId:job.id,actualBytes:BigInt(result.media.bytes.length)});
    const updated=await tx.buildMediaGenerationJob.updateMany({where:{...identity,state:"pending",pollLeaseId:lease.leaseId,
      pollLeaseUntil:{gt:new Date()},creditReservationId:reservation.id},data:{state:"completed",nextPollAt:null,
      pollLeaseId:null,pollLeaseUntil:null,videoImportStage:null,failureCode:null}});
    if(updated.count!==1)throw Error("MEDIA_CREDIT_COMPLETION_LEASE_LOST");
    return tx.buildMediaGenerationJob.findUniqueOrThrow({where:{id:job.id}});
  });
}
