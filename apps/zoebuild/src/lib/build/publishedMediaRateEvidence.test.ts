import {describe,it,expect} from "vitest";
import {calculatePublishedMediaUsageCandidate,estimatePublishedVideoOutputCandidate,PUBLISHED_MEDIA_RATE_EVIDENCE,type MediaReviewUsage} from "./publishedMediaRateEvidence";
import {deriveReviewedMediaQuote,resolveReviewedMediaQuote,resolveReviewedImageSettlementQuote} from "./reviewedMediaPricing";
import {IMAGE_BUDGET_PREFIX} from "./mediaGenerationBudget";
const image={kind:"image",model:PUBLISHED_MEDIA_RATE_EVIDENCE.image.model,textInput:100,cachedTextInput:20,imageInput:200,cachedImageInput:10,imageOutput:1000} as const;
const video={kind:"video",model:PUBLISHED_MEDIA_RATE_EVIDENCE.video.model,input:1000,textOutputIncludingThinking:100,videoOutput:28960} as const;
describe("published media rate review (not dispatch approval)",()=>{
  it("prices all disjoint image categories using exact integer arithmetic",()=>{
    expect(calculatePublishedMediaUsageCandidate(image)).toEqual({costUsdNano:"32145000",creditUnits:"6429"});
  });
  it("includes video input and text/thinking output in addition to video output",()=>{
    expect(calculatePublishedMediaUsageCandidate(video)).toEqual({costUsdNano:"349920000",creditUnits:"69984"});
  });
  it("compares affordable 360p and existing 720p output-only candidates",()=>{
    expect(estimatePublishedVideoOutputCandidate("360p",5)).toEqual({costUsdNano:"115860000",creditUnits:"23172"});
    expect(estimatePublishedVideoOutputCandidate("720p",5)).toEqual({costUsdNano:"347520000",creditUnits:"69504"});
    expect(estimatePublishedVideoOutputCandidate("720p",10).creditUnits).toBe("139008");
  });
  it("fails closed on incomplete, invalid and mismatched counters",()=>{
    for(const value of [undefined,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,"10"]){
      expect(()=>calculatePublishedMediaUsageCandidate({...image,cachedImageInput:value} as unknown as MediaReviewUsage)).toThrow("MEDIA_REVIEW_USAGE_INVALID");
    }
    expect(()=>calculatePublishedMediaUsageCandidate({...video,videoOutput:0})).toThrow("MEDIA_REVIEW_USAGE_INVALID");
    expect(()=>calculatePublishedMediaUsageCandidate({...image,model:"other"})).toThrow("MEDIA_REVIEW_MODEL_MISMATCH");
  });
  it("keeps published rates separate from explicit image reservation authorization",()=>{
    const shape={provider:"openai",kind:"image",model:image.model,aspectRatio:"1:1",quality:"low",background:"opaque",hasReference:false} as const;
    const before=new Date("2026-12-09T23:59:59.999Z");
    const active=new Date("2026-12-10T00:00:00.000Z");
    expect(()=>deriveReviewedMediaQuote({shape,occurredAt:active,registry:[]})).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
    expect(()=>resolveReviewedMediaQuote(shape,before)).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
    const quote=resolveReviewedMediaQuote(shape,active);
    expect(quote.pricingVersionId).toBe(IMAGE_BUDGET_PREFIX+"1:1:low:opaque:new");
    expect(quote.maximumUnits).toBe("20000");
    expect(quote.maximumCostUsdNano).toBe("100000000");
    expect(resolveReviewedImageSettlementQuote({shape,pricingVersionId:quote.pricingVersionId,createdAt:active})).toEqual(quote);
    expect(()=>resolveReviewedImageSettlementQuote({shape:{...shape,hasReference:true},pricingVersionId:quote.pricingVersionId,createdAt:active})).toThrow("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
    expect(()=>resolveReviewedMediaQuote({...shape,model:"unapproved-image-model"},active)).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
    expect(()=>resolveReviewedMediaQuote({provider:"gemini",kind:"video",model:"unapproved-video-model",aspectRatio:"16:9",durationSeconds:5,resolution:"720p",hasReference:false},active)).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
  });
});
