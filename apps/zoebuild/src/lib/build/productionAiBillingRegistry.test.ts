import { describe, expect, it, vi, beforeEach } from "vitest";
import type { AiPricingVersion } from "@zoeskoul/ai-json";
import { ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET } from "@zoeskoul/platform-server/ai-credits/math";
import type {AiJsonTransport} from "@zoeskoul/ai-json";
import {createRequiredZoeBuildPlanningMetering,createRequiredZoeBuildAssistantTransport} from "./serverOwnedZoeBuildMetering";
import {createMeteredZoeBuildAttemptPlanner} from "../../../tests/meteredPlanFixture";
const mocked=vi.hoisted(()=>({file:"",marker:"",read:vi.fn(),reserve:vi.fn(),settle:vi.fn(),transport:vi.fn(),preserve:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",async original=>({
  ...await original<typeof import("@zoeskoul/platform-server/ai-credits/ledger")>(),
  reserveAiCredits:mocked.reserve,settleAiCredits:mocked.settle,
}));
vi.mock("@zoeskoul/platform-server/ai-credits/provider-request",()=>({
  bindAiCreditProviderRequest:vi.fn(),captureAiCreditProviderResponse:vi.fn(),recordAiCreditPricedProviderReceipt:vi.fn(),
}));
vi.mock("./aiCreditResultJournal",()=>({createPrismaAiCreditResultJournal:()=>({restore:async()=>null,preserve:mocked.preserve})}));
vi.mock("./createZoeBuildAiPlanner",()=>({createZoeBuildAiJsonTransport:mocked.transport}));
vi.mock("@zoeskoul/build-ai",()=>({
  createBuildAiPlannerFromJsonTransport:(t:AiJsonTransport)=>({
    generateProjectSpecification:()=>t.generateJsonText({system:"test",user:"build",schemaName:"fixture"}),
  }),
}));
vi.mock("node:fs",async original=>{
  const fs=await original<typeof import("node:fs")>();
  const dir="/run/zoebuild-billing-approval";
  return {...fs,
    lstatSync:(path:string)=>{
      if(path===dir)return {uid:0,mode:0o755,isDirectory:()=>true};
      if(path===dir+"/"+mocked.marker)return {};
      if(String(path).startsWith(dir+"/"))throw Object.assign(Error("absent"),{code:"ENOENT"});
      return fs.lstatSync(path);
    },
    openSync:(path:string,flags:number)=>path===dir+"/current.json"?-2:fs.openSync(path,flags),
    fstatSync:(fd:number)=>fd===-2?{uid:0,mode:0o640,size:mocked.file.length,isFile:()=>true}:fs.fstatSync(fd),
    readFileSync:(fd:number,encoding:BufferEncoding)=>fd===-2?mocked.file:fs.readFileSync(fd,encoding),
    closeSync:(fd:number)=>{if(fd!==-2)fs.closeSync(fd);},
  };
});
vi.mock("@zoeskoul/ai-core/productionAiBillingRegistry",async importOriginal=>({
  ...await importOriginal<typeof import("@zoeskoul/ai-core/productionAiBillingRegistry")>(),
  readProductionAiBillingRegistry:mocked.read,
}));
import { parseProductionAiBillingRegistry, productionPriceVersionId } from "@zoeskoul/ai-core/productionAiBillingRegistry";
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
function resolve(input:unknown,at=initial){
  mocked.read.mockReturnValue(parse(input));
  return resolveProductionZoeBuildBillingProfile(candidate,new Date(at));
}
beforeEach(() => {
  mocked.read.mockReset();
});
describe("canonical production AI pricing",()=>{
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
  it("consumes approved schema 1 without enrollment or administrative renewal",()=>{
    const data=fixture();
    Object.assign(data.operationalReviews[0]!,{evidenceRefs:{}});
    expect(resolve(data,"2031-01-01T00:00:00.000Z").pricingVersionId).toBe(data.profiles[0]!.pricingVersionId);
  });
  it("rejects mutation under an existing immutable price ID",()=>{const data=fixture();const price=data.profiles[0]!.pricingCatalog[0]!;Object.assign(price,{rates:price.rates.map(r=>r.category==="output"?{...r,usdPerMillionTokens:"0.60"}:r)});expect(()=>parse(data)).toThrow("AI_BILLING_REGISTRY_INVALID");});
  it("rejects rate disagreements",()=>{
    const data=fixture();data.priceReviews[0]!.rates.output="0.60";
    expect(()=>resolve(data)).toThrow("AI_BILLING_REVIEW_RATE_MATRIX_MISMATCH");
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
  it.runIf(process.env.PAYMENT_TEST_DATABASE==="isolated22")("reserves only reviewed paid spend and denies emergency stop at the PG17 boundary",async()=>{
    const url=new URL(process.env.DATABASE_URL!);
    expect([url.host,url.username,url.pathname,url.search]).toEqual(["127.0.0.2:5432","zoeskoul_app","/zoeskoul",""]);
    vi.stubEnv("NODE_ENV","production");
    const {prisma:client}=await import("@zoeskoul/db");
    const ledger=await vi.importActual<typeof import("@zoeskoul/platform-server/ai-credits/ledger")>("@zoeskoul/platform-server/ai-credits/ledger");
    const actual=await vi.importActual<typeof import("@zoeskoul/ai-core/productionAiBillingRegistry")>("@zoeskoul/ai-core/productionAiBillingRegistry");
    const userId=JSON.parse(process.env.V22_FIXTURE!).tenantId;
    const {readBuilderPaidAccess}=await import("@zoeskoul/platform-server/billing/platformBuilderPaidAccess");
    expect(await readBuilderPaidAccess({client,userId})).toMatchObject({packageKey:"basic"});
    const before=await ledger.getAiCreditBalance({client,userId});
    mocked.file=JSON.stringify({...multi(),dailyTextBudgetUsdNano:"1000000000"});
    mocked.read.mockImplementation(actual.readProductionAiBillingRegistry);
    const {policy,candidate}=resolveProductionTextOperation("paidEdit");
    const {maximumUnits}=deriveZoeBuildAttemptReservation({candidate,policy,occurredAt:new Date()});
    const args={client,userId,maximumUnits,idempotencyKey:"paid-edit-"+Date.now(),pricingVersionId:policy.pricingVersionId,conversion:policy.conversion,checkTextAuthorization:policy.checkTextAuthorization};
    mocked.marker="disabled-openai-gpt-6-luna";
    await expect(ledger.reserveAiCredits(args)).rejects.toThrow("MODEL_DISABLED");
    mocked.marker="";
    expect((await ledger.reserveAiCredits(args)).created).toBe(true);
    expect((await ledger.reserveAiCredits(args)).created).toBe(false);
    await ledger.releaseUnusedAiReservation({...args,providerNotBilledConfirmed:true});
    expect(await ledger.getAiCreditBalance({client,userId})).toEqual(before);
  },30000);
  it("admits every legacy free and paid path years later with no network or enrollment",async()=>{
    const fetch=vi.fn().mockRejectedValue(Error("provider docs unavailable"));
    vi.stubGlobal("fetch",fetch);
    try{
      const at=new Date("2031-01-01T00:00:00.000Z");
      const registry=parse(fixture());
      mocked.read.mockReturnValue(registry);
      for(const op of ["freePlan","freeEdit","paidPlan","paidEdit"] as const){
        const {policy,candidate}=resolveProductionTextOperation(op,{at});
        expect(policy.checkTextAuthorization!(at)).toBeUndefined();
        expect(BigInt(deriveZoeBuildAttemptReservation({candidate,policy,occurredAt:at}).maximumUnits)).toBeGreaterThan(0n);
      }
      expect((await billingReadinessDetail(at)).summary).toMatchObject({state:"ready",expiresAt:null});
      expect(fetch).not.toHaveBeenCalled();
    } finally {vi.unstubAllGlobals();}
  });
  it.each(["freePlan","paidPlan","freeEdit","paidEdit"] as const)(
    "reserves and settles %s through the legacy registry with simulated usage",async operation=>{
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2031-01-01T00:00:00Z"));
      try{
        const data=fixture(),pricingVersionId=data.profiles[0]!.pricingVersionId;
        mocked.read.mockReturnValue(parse(data));
        const generate=vi.fn(async()=>({
          text:"{}",usage:{provider:"openai" as const,inputTokens:1000,cachedInputTokens:200,outputTokens:100,
            cacheWriteInputTokens:0,reasoningOutputTokens:null,providerRaw:{}},
          metadata:{provider:"openai" as const,model:candidate.model,schemaName:"fixture",temperature:0,
            serviceTier:"default" as const,providerResponseId:"resp-fixture"},
        }));
        const transport:AiJsonTransport={providerId:"openai",model:candidate.model,billingEndpointBaseUrl:"https://api.openai.com/v1",
          capabilities:{text:true,image:false,audio:false,video:false},countInputTokens:async()=>1000,generateJsonText:generate};
        mocked.transport.mockReturnValue(transport);
        mocked.reserve.mockReset().mockImplementationOnce(async args=>{
          args.checkTextAuthorization(new Date());
          return {created:true,status:"reserved",id:"fixture-hold"};
        });
        mocked.settle.mockClear();mocked.preserve.mockClear();
        const fundingScope=operation.startsWith("free")?"free_generation" as const:undefined;
        const input={userId:"fixture-owner",operationId:"op-"+operation,fundingScope};
        if(operation.endsWith("Plan")){
          const metering=createRequiredZoeBuildPlanningMetering(input);
          const planner=createMeteredZoeBuildAttemptPlanner({metering,candidate,attemptIndex:0});
          await planner.generateProjectSpecification({prompt:"build"});
        }else{
          const assistant=createRequiredZoeBuildAssistantTransport({...input,transport,purpose:"edit"});
          await assistant.generateJsonText({system:"test",user:"edit",schemaName:"fixture"});
        }
        expect(mocked.reserve.mock.calls[0]![0].fundingScope).toBe(fundingScope);
        expect(generate).toHaveBeenCalledOnce();
        expect(mocked.reserve.mock.invocationCallOrder[0]!).toBeLessThan(generate.mock.invocationCallOrder[0]!);
        expect(mocked.preserve).toHaveBeenCalledWith(expect.objectContaining({pricingVersionId}));
        expect(mocked.settle).toHaveBeenCalledWith(expect.objectContaining({pricedUsage:{pricingVersionId,costUsdNano:"132000"}}));
      }finally{vi.useRealTimers();}
    });
  it("rechecks emergency stops, routing and supersession before dispatch",()=>{
    const check=resolveProductionTextOperation("paidEdit",{at:now}).policy.checkTextAuthorization!;
    mocked.read.mockReturnValue({...parse(multi()),disabledModels:[oa]});
    expect(()=>check(now)).toThrow("MODEL_DISABLED");
    expect(resolveProductionTextOperation("freeEdit",{at:now}).candidate.provider).toBe("deepseek");
    const next=multi(),entry=next.models[oa];
    const profile=entry.profiles[0]!,price=profile.pricingCatalog[0]!;
    price.rates=price.rates.map(r=>r.category==="input"?{...r,usdPerMillionTokens:"0.11"}:r);
    entry.priceReviews[0]!.rates.input="0.11";
    const id=productionPriceVersionId(price);
    price.id=profile.pricingVersionId=profile.evidence.pricingVersionId=entry.operationalReviews[0]!.pricingVersionId=id;
    mocked.read.mockReturnValue(parse(next));
    expect(()=>check(now)).toThrow("TERMS_CHANGED");
    expect(resolveProductionTextOperation("paidEdit",{at:now}).policy.pricingVersionId).toBe(id);
  });
  it("applies a model emergency stop from the mounted directory without editing prices",async()=>{
    const actual=await vi.importActual<typeof import("@zoeskoul/ai-core/productionAiBillingRegistry")>("@zoeskoul/ai-core/productionAiBillingRegistry");
    mocked.file=JSON.stringify(multi());
    mocked.marker="disabled-openai-gpt-6-luna";
    const registry=actual.readProductionAiBillingRegistry();
    expect(()=>resolveProductionTextOperation("paidEdit",{registry,at:now})).toThrow("MODEL_DISABLED");
    expect(()=>resolveProductionTextOperation("freeEdit",{registry,at:now})).not.toThrow();
    mocked.marker="";
    expect(actual.readProductionAiBillingRegistry().disabledModels).toEqual([]);
  });
  it("isolates an unsupported provider from the valid model",()=>{
    const doc=multi();
    const bad="other/unit";
    const registry=parse({...doc,routes:{...doc.routes,paidPlan:bad},models:{...doc.models,[bad]:{}}});
    expect(()=>resolveProductionTextOperation("paidPlan",{registry,at:now})).toThrow("PROVIDER_NOT_REVIEWED");
    expect(()=>resolveProductionTextOperation("freePlan",{registry,at:now})).not.toThrow();
  });
  it("preserves recorded incidents and ignores an old documentation outage",()=>{
    for(const outcome of ["revoked","changed","ambiguous","controls_changed","unavailable"]){
      const doc=multi();
      Object.assign(doc.models[ds].operationalReviews[0]!,{verification:{approvalSha256:"a".repeat(64),outcome}});
      const registry=parse(doc);
      const resolve=()=>resolveProductionTextOperation("freeEdit",{at:now,registry});
      if(outcome==="unavailable")expect(resolve).not.toThrow();
      else expect(resolve).toThrow("MODEL_DISABLED");
      expect(()=>resolveProductionTextOperation("paidEdit",{at:now,registry})).not.toThrow();
    }
  });
  it("uses the v2 catalog directly without a second matrix or audit files",()=>{
    const doc=multi();
    Reflect.deleteProperty(doc.models[oa].priceReviews[0]!,"rates");
    Reflect.deleteProperty(doc.models[oa].operationalReviews[0]!,"evidenceRefs");
    expect(()=>resolveProductionTextOperation("paidEdit",{at:now,registry:parse(doc)})).not.toThrow();
  });
  it("reports optional daily capacity without affecting chat",async()=>{
    expect(()=>parse({...multi(),dailyTextBudgetUsdNano:"-1"})).toThrow();
    const registry=parse({...multi(),dailyTextBudgetUsdNano:"100000000"});
    const used=vi.fn().mockResolvedValue(90000000n);
    const report=await billingReadinessDetail(now,registry,used);
    expect(used).toHaveBeenCalledOnce();
    expect(report.budget?.remainingUsdNano).toBe("10000000");
    expect(report.models.find(m=>m.key===oa)?.affected).toEqual(["paidEdit"]);
    used.mockRejectedValue(Error("private"));
    const unavailable=await billingReadinessDetail(now,registry,used);
    expect(unavailable.operations.find(item=>item.operation==="paidEdit")?.reason).toBe("AI_BILLING_BUDGET_UNAVAILABLE");
    expect(unavailable.operations.find(item=>item.operation==="conversation")?.ready).toBe(true);
  });
  it("uses a single snapshot, never switches on credential loss, and supports the approved alternative",()=>{
    vi.stubEnv("OPENAI_API_KEY","");
    expect(resolveProductionTextOperation("freeEdit",{at:now}).candidate.provider).toBe("deepseek");
    expect(mocked.read).toHaveBeenCalledOnce();
    expect(()=>resolveProductionTextOperation("paidEdit",{at:now})).toThrow("AI_BILLING_PROVIDER_KEY_MISSING");
    vi.stubEnv("ZOEBUILD_CONVERSATION_ROUTE","reviewed");
    expect(conversationRoute(undefined,now).candidate.provider).toBe("deepseek");
    vi.stubEnv("DEEPSEEK_API_KEY","");
    expect(()=>conversationRoute(undefined,now)).toThrow("AI_BILLING_PROVIDER_KEY_MISSING");
    vi.stubEnv("OPENAI_API_KEY","fixture-only");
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
  it("distinguishes immutable price expiry from an overdue operational review",async()=>{
    const report=await billingReadinessDetail(now);
    expect(report.models.find(m=>m.key===ds)).toMatchObject({reason:null,effectiveUntil:"2026-12-24T00:00:00.000Z"});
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
