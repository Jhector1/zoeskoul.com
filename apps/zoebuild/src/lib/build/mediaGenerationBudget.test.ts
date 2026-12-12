import {describe,expect,it} from "vitest";
import {IMAGE_BUDGET_MODEL,IMAGE_BUDGET_START,imageGenerationBudget} from "./mediaGenerationBudget";
import {hasReviewedMediaPrice,resolveReviewedMediaQuote,resolveReviewedImageSettlementQuote,resolveReviewedVideoSettlementQuote} from "./reviewedMediaPricing";
const now=new Date("2026-12-10T08:00:00Z");
const shape={kind:"image",provider:"openai",model:IMAGE_BUDGET_MODEL,aspectRatio:"1:1",quality:"medium",background:"opaque",hasReference:false} as const;
describe("canonical non-expiring image admission",()=>{
 it("admits all supported shape combinations and binds historical settlement exactly",()=>{
   const ids=new Set<string>();
   for(const aspectRatio of ["1:1","3:2","2:3"] as const)for(const quality of ["low","medium","high"] as const)for(const background of ["opaque","transparent"] as const)for(const hasReference of [false,true]){
     const s={...shape,aspectRatio,quality,background,hasReference};const q=resolveReviewedMediaQuote(s,now);
     expect(q.maximumUnits).toBe(({low:20000,medium:40000,high:100000}[quality]+(hasReference?20000:0)).toString());
     expect(resolveReviewedImageSettlementQuote({pricingVersionId:q.pricingVersionId,shape:s,createdAt:now})).toEqual(q);ids.add(q.pricingVersionId);
     expect(()=>resolveReviewedImageSettlementQuote({pricingVersionId:q.pricingVersionId,shape:{...s,hasReference:!hasReference},createdAt:now})).toThrow("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
   }
   expect(ids.size).toBe(36);
 });
 it("does not expire or reinterpret historical pilot pricing",()=>{
   expect(hasReviewedMediaPrice("image",IMAGE_BUDGET_MODEL,new Date("2030-01-01"))).toBe(true);
   expect(imageGenerationBudget(shape,new Date(Date.parse(IMAGE_BUDGET_START)-1))).toBeNull();
   expect(imageGenerationBudget({...shape,model:"unreviewed"},now)).toBeNull();
   expect(hasReviewedMediaPrice("video","gemini-omni-1.2-flash",now)).toBe(true);
   expect(imageGenerationBudget(shape,new Date(NaN))).toBeNull();
 });
});

it("pins all video reservation shapes and rejects mismatched settlement",()=>{
 const ids=new Set<string>();
 for(const aspectRatio of ["16:9","9:16"] as const)for(const durationSeconds of [5,10] as const)for(const resolution of ["360p","720p"] as const)for(const hasReference of [false,true]){
  const s={kind:"video",provider:"gemini",model:"gemini-omni-1.2-flash",aspectRatio,durationSeconds,resolution,hasReference} as const;
  const q=resolveReviewedMediaQuote(s,now);ids.add(q.pricingVersionId);
  expect(resolveReviewedVideoSettlementQuote({...s,pricingVersionId:q.pricingVersionId,createdAt:now})).toEqual(q);
  expect(()=>resolveReviewedVideoSettlementQuote({...s,durationSeconds:durationSeconds===5?10:5,pricingVersionId:q.pricingVersionId,createdAt:now})).toThrow("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
 }
 expect(ids.size).toBe(16);
});
