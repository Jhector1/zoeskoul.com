import {describe,expect,it} from "vitest";
import {REUSABLE_CREDIT_REVIEW_FIELDS,createCreditReviewPolicy,parseCreditReviewPolicy,creditReviewReady,creditReviewFeeCeiling,assembleReviewedCreditCatalog,parseCreditOfferDrafts,confirmedCreditReviewDraft} from "./zoeBuildAiCreditReviewPolicy";
const now=new Date("2026-12-18T00:00:00.000Z");
const product="prod_reviewed";
const draft={fixedFeeUsdNano:"300000000",feeRateBps:400,maximumAmountUsdMinor:10000,evidenceRefs:Object.fromEntries(REUSABLE_CREDIT_REVIEW_FIELDS.map((k,i)=>[k,`fixture-review-${i}`]))};
const id="12345678-1234-4123-8123-123456789abc";
const offers=[{priceId:"price_a",amountUsdMinor:500,creditUnits:"500000"},{priceId:"price_b",amountUsdMinor:1000,creditUnits:"800000"}];
describe("reusable credit review policy",()=>{
 it("derives amount-specific conservative fees using exact integer units and pins every evidence reference",()=>{
  const configuration=createCreditReviewPolicy(draft,product,now);
  expect(creditReviewFeeCeiling(configuration,500)).toBe("500000000");
  expect(creditReviewFeeCeiling(configuration,1000)).toBe("700000000");
  expect(creditReviewFeeCeiling(configuration,10001)).toBeNull();
  expect(creditReviewFeeCeiling(configuration,501)).toBe("510000000");
  const catalog=assembleReviewedCreditCatalog(offers,{id,configuration},product,now);
  expect(catalog.packs[0]?.evidenceRefs).toMatchObject({stripeLivePrice:"stripe:price_a",merchantProcessingFees:`policy:${id}#merchantProcessingFees`});
  expect(catalog.packs[1]?.processorFeeUpperBoundUsdNano).toBe("700000000");
 });
 it("blocks stale or differently scoped review; retiring all offers remains available",()=>{
  const configuration=createCreditReviewPolicy(draft,product,now);
  expect(creditReviewReady(configuration,product,new Date(configuration.expiresAt))).toBe(false);
  expect(creditReviewReady(configuration,"prod_different",now)).toBe(false);
  expect(creditReviewReady({...configuration,conversionVersionId:"old"},product,now)).toBe(false);
  expect(()=>assembleReviewedCreditCatalog(offers,null,product,now)).toThrow("AI_CREDIT_REVIEW_REQUIRED");
  expect(()=>assembleReviewedCreditCatalog(offers,{id,configuration},"prod_other",now)).toThrow("AI_CREDIT_REVIEW_REQUIRED");
  expect(assembleReviewedCreditCatalog([],null,undefined,now).packs).toEqual([]);
 });
 it("rejects incomplete, fabricated shape, invalid schedule and browser-supplied offer fee",()=>{
  for(const bad of [{...draft,evidenceRefs:{}},{...draft,feeRateBps:-1},{...draft,fixedFeeUsdNano:"0",feeRateBps:0},{...draft,reviewedAt:now.toISOString()},{...draft,maximumAmountUsdMinor:50001}])expect(()=>createCreditReviewPolicy(bad,product,now)).toThrow();
  const configuration=createCreditReviewPolicy(draft,product,now);
  expect(()=>parseCreditReviewPolicy({...configuration,expiresAt:new Date(now.getTime()+1000).toISOString()})).toThrow();
  expect(()=>parseCreditOfferDrafts([{...offers[0],processorFeeUpperBoundUsdNano:"1"}])).toThrow();
  expect(()=>assembleReviewedCreditCatalog([{...offers[0]!,creditUnits:"999999999"}],{id,configuration},product,now)).toThrow();
 });
});

describe("authenticated review confirmation",()=>{
 const terms={fixedFeeUsdNano:"300000000",feeRateBps:600,expectedMaximumAmountUsdMinor:500};
 it("derives the ceiling from discovered prices and issues unique attestation topic references",()=>{
  const confirmed=confirmedCreditReviewDraft(terms,[{amountUsdMinor:500}],id);
  expect(confirmed.maximumAmountUsdMinor).toBe(500);
  expect(Object.values(confirmed.evidenceRefs)).toHaveLength(REUSABLE_CREDIT_REVIEW_FIELDS.length);
  expect(confirmed.evidenceRefs.merchantProcessingFees).toBe(`admin-attestation:${id}#merchantProcessingFees`);
  expect(creditReviewFeeCeiling(createCreditReviewPolicy(confirmed,product,now),500)).toBe("600000000");
 });
 it("blocks price-list drift, empty prices and caller evidence",()=>{
  expect(()=>confirmedCreditReviewDraft(terms,[],id)).toThrow();
  expect(()=>confirmedCreditReviewDraft(terms,[{amountUsdMinor:600}],id)).toThrow();
  expect(()=>confirmedCreditReviewDraft({...terms,evidenceRefs:{}},[{amountUsdMinor:500}],id)).toThrow();
  expect(()=>confirmedCreditReviewDraft({...terms,feeRateBps:10000},[{amountUsdMinor:500}],id)).toThrow();
 });
});
