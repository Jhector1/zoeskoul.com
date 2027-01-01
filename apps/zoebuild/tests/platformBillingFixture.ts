// Synthetic terms for isolated tests only. Never publish as operator evidence.
import type { AiPricingVersion } from "@zoeskoul/ai-json";
import { ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET } from "@zoeskoul/platform-server/ai-credits/math";
import { productionPriceVersionId } from "@zoeskoul/ai-core/productionAiBillingRegistry";
import { PROJECT_TEXT_CANDIDATE } from "@zoeskoul/ai-core/projectTextPolicyBounds";

const sourceUrl="https://developers.openai.com/api/docs/models/gpt-6-luna";
const candidate=PROJECT_TEXT_CANDIDATE;
export function billingFixture(observedAt:string,initial:string) {
  const rates={input:"0.10",cached_input:"0.01",cache_write:"0.125",output:"0.50"};
  const price:Omit<AiPricingVersion,"id">={provider:"openai",model:candidate.model,currency:"USD",effectiveFrom:initial,
    rates:Object.entries(rates).map(([category,usdPerMillionTokens])=>({category:category as keyof typeof rates,usdPerMillionTokens}))};
  const id=productionPriceVersionId(price);
  const conversion={...ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion};
  return {schemaVersion:1,profiles:[{pricingCatalog:[{id,...price}],pricingVersionId:id,conversion,
    maxCombinedInputTokens:272000,maxOutputTokens:16384,maxBillableOutputTokens:16384,
    evidence:{sourceUrl,verifiedAt:observedAt,verifierId:"fixture-verifier",provider:"openai",model:candidate.model,pricingVersionId:id,
      inputLimitCoversAllBilledInput:true,outputLimitCoversReasoningTokens:true,noOtherBillableFeatures:true}}],
    priceReviews:[{provider:"openai",model:candidate.model,sourceUrl,observedAt,initialObservedAt:initial,processingTier:"default",region:"global",
      longContextStartsAboveInputTokens:272000,maximumModelOutputTokens:128000,rates}],
    operationalReviews:[{provider:"openai",model:candidate.model,pricingVersionId:id,conversionVersionId:conversion.versionId,
      reviewedAt:observedAt,reviewerId:"fixture-reviewer",processingTier:"default",processingEndpoint:"https://api.openai.com/v1",regionScope:"global",
      evidenceRefs:{providerAccountRegion:"fixture/account",creditConversionEconomics:"fixture/conversion",verifiedFundingAndReversals:"fixture/funding",
        uncertainChargeReconciliation:"fixture/reconciliation",generationAndEditRouteEnforcement:"fixture/routes",billingOperationsAndAudit:"fixture/operations"}}]};
}
