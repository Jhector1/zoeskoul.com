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
  it("refuses stale model and price evidence independently of administrative freshness",()=>{
    const at="2026-12-23T00:00:00.000Z";
    for(const kind of ["model","price","ops"]){const data=fixture(refreshed);if(kind==="model")data.profiles[0]!.evidence.verifiedAt=initial;else if(kind==="price")data.priceReviews[0]!.observedAt=initial;else data.operationalReviews[0]!.reviewedAt=initial;
      if(kind==="ops")expect(()=>resolve(data,at)).not.toThrow();else expect(()=>resolve(data,at)).toThrow(/STALE|EXPIRED/);}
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

import {afterEach} from "vitest";
import {resolveProductionTextOperation,conversationRoute} from "./zoeProductionBillingGate";
import {billingReadinessDetail} from "./billingReadinessDetail";
const ds="deepseek/unit-test";
const oa="openai/gpt-6-luna";
const now=new Date("2026-12-23T00:00:00.000Z");
function multi(limit=16000,effectiveUntil="2026-12-24T00:00:00.000Z"){
  const {schemaVersion:_,...openai}=fixture(refreshed);
  const deepseek=structuredClone(openai);
  const profile=deepseek.profiles[0]!,review=deepseek.priceReviews[0]!,ops=deepseek.operationalReviews[0]!;
  const identity={provider:"deepseek" as const,model:"unit-test"};
  const sourceUrl="https://api-docs.deepseek.com/unit";
  const existing=profile.pricingCatalog[0]!;
  const price={...existing,...identity,effectiveUntil,rates:existing.rates.map(r=>r.category==="cache_write"?{...r,usdPerMillionTokens:"0"}:r)};
  const pricingVersionId=productionPriceVersionId(price);
  Object.assign(profile,{pricingVersionId,pricingCatalog:[{...price,id:pricingVersionId}],maxCombinedInputTokens:limit});
  Object.assign(profile.evidence,identity,{pricingVersionId,providerEnforcedInputLimit:limit,sourceUrl});
  Object.assign(review,identity,{sourceUrl});review.rates.cache_write="0";
  Object.assign(ops,identity,{pricingVersionId,processingEndpoint:"https://api.deepseek.com",reviewedAt:initial});
  return {schemaVersion:2,routes:{freePlan:oa,paidPlan:ds,freeEdit:ds,paidEdit:oa,conversation:ds},models:{[oa]:openai,[ds]:deepseek}};
}
describe("operator-routed billing",()=>{
  beforeEach(()=>{
    vi.stubEnv("ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID","v1");
    vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V1",Buffer.alloc(32,1).toString("base64"));
    vi.stubEnv("OPENAI_API_KEY","fixture-only");
    vi.stubEnv("DEEPSEEK_API_KEY","fixture-deepseek");
    vi.stubEnv("DEEPSEEK_BASE_URL",undefined);
    vi.stubEnv("ZOEBUILD_CONVERSATION_ROUTE",undefined);
    mocked.read.mockReturnValue(parse(multi()));
  });
  afterEach(()=>vi.unstubAllEnvs());
  it("uses a single snapshot, never switches on credential loss, and supports the approved alternative",()=>{
    vi.stubEnv("OPENAI_API_KEY","");
    expect(resolveProductionTextOperation("freeEdit",{at:now}).candidate.provider).toBe("deepseek");
    expect(mocked.read).toHaveBeenCalledOnce();
    expect(()=>resolveProductionTextOperation("paidEdit",{at:now})).toThrow("AI_BILLING_PROVIDER_KEY_MISSING");
    vi.stubEnv("ZOEBUILD_CONVERSATION_ROUTE","reviewed");
    expect(conversationRoute(undefined,now).candidate.provider).toBe("deepseek");
    vi.stubEnv("DEEPSEEK_API_KEY","");
    expect(()=>conversationRoute(undefined,now)).toThrow("AI_BILLING_PROVIDER_KEY_MISSING");
    vi.stubEnv("OPENAI_API_KEY","fixture");
    expect(resolveProductionTextOperation("freePlan",{at:now}).policy.maxOutputTokens).toBe(4096);
    expect(()=>resolveProductionTextOperation("paidPlan",{at:now})).toThrow("AI_BILLING_PROVIDER_KEY_MISSING");
  });
  it("isolates a missing price or a changed rate from the other provider",()=>{
    const bad=multi();bad.models[ds].profiles[0]!.pricingCatalog=[];
    expect(()=>resolveProductionTextOperation("freeEdit",{registry:parse(bad),at:now})).toThrow("AI_BILLING_REGISTRY_INVALID");
    expect(resolveProductionTextOperation("paidEdit",{registry:parse(bad),at:now}).candidate.provider).toBe("openai");
    const mismatch=multi();mismatch.models[ds].priceReviews[0]!.rates.output="212";
    expect(()=>resolveProductionTextOperation("paidPlan",{registry:parse(mismatch),at:now})).toThrow("RATE_MATRIX_MISMATCH");
    expect(()=>resolveProductionTextOperation("freePlan",{registry:parse(mismatch),at:now})).not.toThrow();
  });
  it("distinguishes immutable price expiry from an overdue operational review",()=>{
    const report=billingReadinessDetail(now);
    expect(report.models.find(m=>m.key===ds)).toMatchObject({reviewDue:true,reason:null,health:{state:"renewal_due"}});
    expect(JSON.stringify(report)).not.toMatch(/fixture-|evidenceRefs|sourceUrl/);
    expect(()=>resolveProductionTextOperation("paidPlan",{at:new Date("2026-12-24T00:00:00.000Z")})).toThrow("AI_BILLING_PRICE_EXPIRED");
  });
  it("distinguishes changed economic terms from an absent route",()=>{
    const doc=multi();
    Object.assign(doc.models[ds].profiles[0]!.pricingCatalog[0]!,{id:"wrong-id"});
    expect(()=>resolveProductionTextOperation("paidPlan",{at:now,registry:parse(doc)})).toThrow("AI_BILLING_TERMS_CHANGED");
    expect(()=>resolveProductionTextOperation("paidPlan",{at:now,registry:parse({...doc,routes:{...doc.routes,paidPlan:null}})})).toThrow("ROUTE_NOT_APPROVED");
  });
  it("blocks changed routes, custom endpoints and false short input bounds",()=>{
    expect(()=>resolveProductionTextOperation("freeEdit",{at:now,expected:PROJECT_TEXT_CANDIDATE})).toThrow("AI_BILLING_ROUTE_CHANGED");
    expect(()=>resolveProductionTextOperation("paidPlan",{at:now,registry:parse(multi(21000))})).toThrow("OUT_OF_SCOPE");
    vi.stubEnv("DEEPSEEK_BASE_URL","https://invalid.example");
    expect(()=>resolveProductionTextOperation("paidPlan",{at:now})).toThrow("ENDPOINT_UNAPPROVED");
  });
  it("keeps the ordinary conversation route independent of prices and encryption",()=>{
    mocked.read.mockImplementation(()=>{throw Error("AI_BILLING_REGISTRY_INVALID")});
    vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V1","");
    expect(conversationRoute().candidate.provider).toBe("openai");
    expect(mocked.read).not.toHaveBeenCalled();
  });
});
