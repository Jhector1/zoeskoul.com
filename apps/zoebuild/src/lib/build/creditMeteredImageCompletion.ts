import "server-only";
import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application";
import {createHash} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {isLocalImageRiskBudgetPrice} from "@zoeskoul/platform-server/ai-credits/math";
import {settleAiCreditsInTransaction} from "@zoeskoul/platform-server/ai-credits/ledger";
import {settleMeteredMediaOriginalInTransaction} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {mediaPricingShape,resolveReviewedImageSettlementQuote} from "./reviewedMediaPricing";
import {reviewOpenAiImageUsage} from "./openAiImageUsageReview";
import {mediaGenerationFingerprint,type MediaGenerationInput,type MediaGenerationJob} from "./zoeMediaGeneration";
import type {ZoeMediaProviderResult} from "./zoeMediaGenerationProvider";

type Scope=Readonly<{ownerId:string;buildProjectId:string;modelId:string;request:MediaGenerationInput}>;
type Completed=Extract<ZoeMediaProviderResult,{state:"completed"}>;
/** Only the server-owned exclusive dispatch may pass its original HTTPS result.
 * Image job schema has no provider response ID; never reconstruct a result from
 * asset metadata or a browser. No public dispatch is authorized by this helper. */
export async function completeCreditMeteredImage(input:Scope,claimed:MediaGenerationJob,result:Completed){
  const evidence=result.providerEvidence;
  if(claimed.id!==input.request.requestId||evidence?.provider!=="openai"||evidence.model!==input.modelId||
    !/^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,159}$/.test(evidence.responseId)||result.media.mimeType!=="image/png"||
    !(result.media.bytes instanceof Uint8Array)||!result.media.bytes.length||result.media.bytes.length>ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes)
    throw Error("MEDIA_CREDIT_COMPLETION_EVIDENCE_INVALID");
  const priced=reviewOpenAiImageUsage(input.modelId,result.usage);
  const sha256=createHash("sha256").update(result.media.bytes).digest("hex");
  return prisma.$transaction(async tx=>{
    const identity={id:claimed.id,ownerId:input.ownerId,buildProjectId:input.buildProjectId,providerId:"openai",
      modelId:input.modelId,kind:"image",funding:"credit-metered",requestSha256:mediaGenerationFingerprint(input.request,input.modelId)};
    const job=await tx.buildMediaGenerationJob.findFirst({where:identity,include:{creditReservation:true}});
    if(!job||!job.creditReservation||job.creditReservation.userId!==input.ownerId||job.assetId!==claimed.assetId)
      throw Error("MEDIA_CREDIT_COMPLETION_SCOPE_INVALID");
    if(!await tx.buildProject.findFirst({where:{id:input.buildProjectId,status:{not:"archived"},codeProject:{ownerId:input.ownerId,archivedAt:null}},select:{id:true}}))
      throw Error("MEDIA_CREDIT_COMPLETION_SCOPE_INVALID");
    const r=job.creditReservation;
    const quote=resolveReviewedImageSettlementQuote({pricingVersionId:r.pricingVersionId,shape:mediaPricingShape(input.request,input.modelId),createdAt:job.createdAt});
    if(r.maximumUnits.toString()!==quote.maximumUnits||r.conversionVersionId!==quote.conversion.versionId||
      r.creditUnitsPerCredit.toString()!==quote.conversion.creditUnitsPerCredit||r.creditValueUsdNano.toString()!==quote.conversion.creditValueUsdNano||
      r.markupNumerator.toString()!==quote.conversion.markupNumerator||r.markupDenominator.toString()!==quote.conversion.markupDenominator)
      throw Error("MEDIA_CREDIT_COMPLETION_PRICE_MISMATCH");
    const riskBudget=isLocalImageRiskBudgetPrice(r.pricingVersionId);
    if(!riskBudget&&BigInt(priced.costUsdNano)>BigInt(quote.maximumCostUsdNano))throw Error("MEDIA_CREDIT_COMPLETION_EXCEEDS_QUOTE");
    if(!await tx.buildMediaAsset.findFirst({where:{id:job.assetId,ownerId:job.ownerId,buildProjectId:job.buildProjectId,
      kind:"image",origin:"generated",visibility:"private",state:"ready",mimeType:"image/png",providerId:job.providerId,
      modelId:job.modelId,sha256,byteLength:result.media.bytes.length},select:{id:true}}))throw Error("MEDIA_CREDIT_COMPLETION_ASSET_REQUIRED");
    // An existing completed job is returned by the claim; do not accept a new
    // receipt even with the same cost (there is no persisted response ID yet).
    if(job.state!=="dispatching"||r.status!=="reserved")throw Error("MEDIA_CREDIT_COMPLETION_STATE_REQUIRED");
    await settleAiCreditsInTransaction(tx,{userId:job.ownerId,idempotencyKey:r.idempotencyKey,
      pricedUsage:{pricingVersionId:r.pricingVersionId,costUsdNano:priced.costUsdNano},
      ...(riskBudget?{absorbLocalImageOverrun:true as const}:{})});
    await settleMeteredMediaOriginalInTransaction(tx,{ownerId:job.ownerId,jobId:job.id,actualBytes:BigInt(result.media.bytes.length)});
    const updated=await tx.buildMediaGenerationJob.updateMany({where:{...identity,state:"dispatching",creditReservationId:r.id},data:{state:"completed"}});
    if(updated.count!==1)throw Error("MEDIA_CREDIT_COMPLETION_STATE_LOST");
    return tx.buildMediaGenerationJob.findUniqueOrThrow({where:{id:job.id}});
  });
}
