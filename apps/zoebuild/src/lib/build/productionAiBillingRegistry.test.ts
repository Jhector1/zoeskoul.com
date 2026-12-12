import { describe, expect, it, vi, beforeEach } from "vitest";
import type { AiPricingVersion } from "@zoeskoul/ai-json";
import { ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET } from "@zoeskoul/platform-server/ai-credits/math";
const mocked=vi.hoisted(()=>({read:vi.fn()}));
vi.mock("./productionAiBillingRegistry",async importOriginal=>({
  ...await importOriginal<typeof import("./productionAiBillingRegistry")>(),
  readProductionAiBillingRegistry:mocked.read,
}));
import { parseProductionAiBillingRegistry, productionPriceVersionId } from "./productionAiBillingRegistry";
import { resolveProductionZoeBuildBillingProfile } from "./reviewedAiBillingRegistry";
import { deriveZoeBuildAttemptReservation } from "./verifiedAiCreditReservationPolicy";
import { PROJECT_TEXT_CANDIDATE, boundReviewedProjectTextPolicy } from "./projectTextPolicyBounds";

// TEST FIXTURES ONLY. These records certify no account, pricing or payment.
const initial="2026-12-12T00:00:00.000Z";
const refreshed="2026-12-18T00:00:00.000Z";
const sourceUrl="https://developers.openai.com/api/docs/models/gpt-6-luna";
const candidate=PROJECT_TEXT_CANDIDATE;
function fixture(observedAt=initial) {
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
const parse=(input:unknown)=>parseProductionAiBillingRegistry(JSON.stringify(input));
function resolve(input:unknown,at=initial){mocked.read.mockReturnValue(parse(input));return resolveProductionZoeBuildBillingProfile(candidate,new Date(at));}
beforeEach(() => {
  mocked.read.mockReset();
});
describe("renewable production AI billing approval",()=>{
  it("fails closed with no operator publication",()=>{mocked.read.mockImplementation(()=>{throw Error("AI_BILLING_MODEL_NOT_REVIEWED");});expect(()=>resolveProductionZoeBuildBillingProfile(candidate,new Date(initial))).toThrow("AI_BILLING_MODEL_NOT_REVIEWED");});
  it("uses the real independent review validators and bounds both project purposes",()=>{
    const policy=resolve(fixture());
    for(const purpose of ["short_text","agent_step"] as const){const result=deriveZoeBuildAttemptReservation({candidate,policy:boundReviewedProjectTextPolicy(policy,purpose),occurredAt:new Date(initial)});expect(BigInt(result.maximumUnits)).toBeGreaterThan(0n);}
  });
  it("renews dates without changing the price version, amounts or reservations",()=>{
    const a=resolve(fixture());const b=resolve(fixture(refreshed),"2026-12-23T00:00:00.000Z");
    expect(a.pricingVersionId).toBe(b.pricingVersionId);expect(a.pricingCatalog).toEqual(b.pricingCatalog);
    expect(deriveZoeBuildAttemptReservation({candidate,policy:a,occurredAt:new Date(initial)})).toEqual(deriveZoeBuildAttemptReservation({candidate,policy:b,occurredAt:new Date("2026-12-23T00:00:00.000Z")}));
  });
  it("refuses stale model, published and operational approvals separately",()=>{
    const at="2026-12-23T00:00:00.000Z";
    for(const kind of ["model","price","ops"]){const data=fixture(refreshed);if(kind==="model")data.profiles[0]!.evidence.verifiedAt=initial;else if(kind==="price")data.priceReviews[0]!.observedAt=initial;else data.operationalReviews[0]!.reviewedAt=initial;
      expect(()=>resolve(data,at)).toThrow(/STALE|EXPIRED/);}
  });
  it("rejects mutation under an existing immutable price ID",()=>{const data=fixture();const price=data.profiles[0]!.pricingCatalog[0]!;Object.assign(price,{rates:price.rates.map(r=>r.category==="output"?{...r,usdPerMillionTokens:"0.60"}:r)});expect(()=>parse(data)).toThrow("AI_BILLING_REGISTRY_INVALID");});
  it("rejects rate disagreements and incomplete operational evidence",()=>{
    const data=fixture();data.priceReviews[0]!.rates.output="0.60";expect(()=>resolve(data)).toThrow("AI_BILLING_REVIEW_RATE_MATRIX_MISMATCH");
    const incomplete=fixture();incomplete.operationalReviews[0]!.evidenceRefs.billingOperationsAndAudit="";expect(()=>resolve(incomplete)).toThrow("AI_BILLING_OPERATIONS_EVIDENCE_INCOMPLETE");
  });
  it("rejects duplicate profiles, unapproved model, overbroad cap and nonboolean attestation",()=>{
    const duplicate=fixture();duplicate.profiles.push(duplicate.profiles[0]!);expect(()=>parse(duplicate)).toThrow("AI_BILLING_REGISTRY_INVALID");
    const data=fixture();Object.assign(data.profiles[0]!.evidence,{model:"gpt-6.1-sol"});expect(()=>parse(data)).toThrow("AI_BILLING_REGISTRY_INVALID");
    const cap=fixture();cap.profiles[0]!.maxCombinedInputTokens=272001;expect(()=>parse(cap)).toThrow("AI_BILLING_REGISTRY_INVALID");
    const bad=fixture();Object.assign(bad.profiles[0]!.evidence,{noOtherBillableFeatures:"true"});expect(()=>parse(bad)).toThrow("AI_BILLING_REGISTRY_INVALID");
  });
});
