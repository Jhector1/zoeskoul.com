import {describe, expect, it} from "vitest";
import {deriveLocalImageRiskBudgetQuote} from "./reviewedMediaPricing";
import {hasReviewedMediaPrice,deriveReviewedImageSettlementQuote,resolveReviewedImageSettlementQuote,OPENAI_IMAGE_USAGE_RATE_VERSION,deriveReviewedVideoSettlementQuote,resolveReviewedVideoSettlementQuote,GEMINI_VIDEO_USAGE_RATE_VERSION,deriveReviewedMediaQuote, mediaPricingShape, resolveReviewedMediaQuote, type MediaPricingShape, type ReviewedMediaPrice} from "./reviewedMediaPricing";

// Synthetic prices test arithmetic only; never imported into runtime registry.
const now=new Date("2026-12-01T00:00:00Z");
const image=mediaPricingShape({requestId:"test",kind:"image",prompt:"example",aspectRatio:"1:1",quality:"low",background:"opaque"},"test-image");
const video=mediaPricingShape({requestId:"test",kind:"video",prompt:"example",aspectRatio:"16:9",durationSeconds:5,resolution:"720p"},"test-video");
const review:ReviewedMediaPrice={shape:image,pricingVersionId:"fixture-image-v1",maximumCostUsdNano:"25000000",sourceUrl:"https://openai.com/fixture",verifiedAt:now.toISOString(),verifierId:"fixture",allBillableInputsAndOutputsBounded:true};
const derive=(shape:MediaPricingShape=image, registry:readonly ReviewedMediaPrice[]=[review],occurredAt=now)=>deriveReviewedMediaQuote({shape,registry,occurredAt});
describe("reviewed media price ceilings",()=>{
  it("refuses unreviewed runtime image and video requests",()=>{
    expect(()=>resolveReviewedMediaQuote(image,now)).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
    expect(()=>resolveReviewedMediaQuote(video,now)).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
  });
  it("uses canonical credit conversion and a positive rounded-up ceiling",()=>{
    expect(derive()).toMatchObject({maximumUnits:"5000",maximumCostUsdNano:"25000000",pricingVersionId:"fixture-image-v1"});
    expect(derive(image,[{...review,maximumCostUsdNano:"1"}]).maximumUnits).toBe("1");
  });
  it("never reuses an image quote for another model, size, quality, background or reference",()=>{
    if(image.kind!=="image")throw Error("fixture");
    for(const shape of [{...image,model:"different"},{...image,aspectRatio:"3:2" as const},{...image,quality:"high" as const},{...image,background:"transparent" as const},{...image,hasReference:true}])
      expect(()=>derive(shape)).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
  });
  it("matches video duration, resolution, aspect and reference independently",()=>{
    if(video.kind!=="video")throw Error("fixture");
    const v={...review,shape:video,sourceUrl:"https://ai.google.dev/fixture",maximumCostUsdNano:"250000000"};
    expect(derive(video,[v]).maximumUnits).toBe("50000");
    for(const shape of [{...video,durationSeconds:10 as const},{...video,aspectRatio:"9:16" as const},{...video,hasReference:true}])
      expect(()=>derive(shape,[v])).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
    expect(()=>derive({...video,resolution:"1080p"} as unknown as MediaPricingShape,[v])).toThrow("MEDIA_BILLING_SHAPE_INVALID");
  });
  it("refuses duplicate, expired and future reviews",()=>{
    expect(()=>derive(image,[review,review])).toThrow("MEDIA_BILLING_PRICE_AMBIGUOUS");
    expect(()=>derive(image,[review],new Date("2026-12-09T00:00:00Z"))).not.toThrow();
    expect(()=>derive(image,[{...review,effectiveUntil:"2026-12-09T00:00:00Z"}],new Date("2026-12-09T00:00:00Z"))).toThrow("MEDIA_BILLING_PRICE_STALE");
    expect(()=>derive(image,[review],new Date("2026-11-30T00:00:00Z"))).toThrow("MEDIA_BILLING_PRICE_STALE");
  });
  it("refuses invalid sources, unknown fee coverage and nonpositive ceilings",()=>{
    for(const sourceUrl of ["https://openai.com.evil.invalid/fixture","http://openai.com/fixture","https://user@openai.com/fixture"])
      expect(()=>derive(image,[{...review,sourceUrl}])).toThrow("MEDIA_BILLING_SOURCE_INVALID");
    for(const maximumCostUsdNano of ["0","-1","1.5","01"])
      expect(()=>derive(image,[{...review,maximumCostUsdNano}])).toThrow("MEDIA_BILLING_PRICE_INVALID");
    expect(()=>derive(image,[{...review,allBillableInputsAndOutputsBounded:false} as unknown as ReviewedMediaPrice])).toThrow("MEDIA_BILLING_PRICE_INVALID");
  });
});

describe("immutable video settlement quote",()=>{
  const price:ReviewedMediaPrice={...review,shape:video,pricingVersionId:"fixture-video-v1",sourceUrl:"https://ai.google.dev/fixture",maximumCostUsdNano:"500000000",usageRateVersionId:GEMINI_VIDEO_USAGE_RATE_VERSION};
  const input={pricingVersionId:price.pricingVersionId,model:video.model,aspectRatio:"16:9",durationSeconds:5,resolution:"720p",createdAt:now};
  it("keeps 360p pricing separate from 720p and binds the settlement resolution",()=>{
    if(video.kind!=="video")throw Error("fixture");
    const low={...price,shape:{...video,resolution:"360p" as const},pricingVersionId:"fixture-low"};
    expect(derive(low.shape,[low]).maximumUnits).toBe("100000");
    expect(()=>derive(video,[low])).toThrow("PRICE_NOT_REVIEWED");
    expect(deriveReviewedVideoSettlementQuote({...input,pricingVersionId:low.pricingVersionId,resolution:"360p",registry:[low]}).maximumUnits).toBe("100000");
    expect(()=>deriveReviewedVideoSettlementQuote({...input,pricingVersionId:low.pricingVersionId,registry:[low]})).toThrow("PRICE_MISMATCH");
  });
  it("requires exactly the original price and rate snapshot",()=>{
    expect(deriveReviewedVideoSettlementQuote({...input,registry:[price]})).toMatchObject({pricingVersionId:price.pricingVersionId,maximumUnits:"100000"});
    for(const registry of [[],[price,price],[{...price,usageRateVersionId:"other"}],[{...price,usageRateVersionId:undefined}]])
      expect(()=>deriveReviewedVideoSettlementQuote({...input,registry})).toThrow();
    expect(()=>deriveReviewedVideoSettlementQuote({...input,durationSeconds:10,registry:[price]})).toThrow();
    expect(()=>resolveReviewedVideoSettlementQuote(input)).toThrow("MEDIA_BILLING_SETTLEMENT_PRICE_NOT_REVIEWED");
  });
});

describe("immutable image settlement quote",()=>{
  const price={...review,usageRateVersionId:OPENAI_IMAGE_USAGE_RATE_VERSION};
  const input={pricingVersionId:price.pricingVersionId,shape:image,createdAt:now};
  it("requires original version and exact image configuration",()=>{
    expect(deriveReviewedImageSettlementQuote({...input,registry:[price]}).maximumUnits).toBe("5000");
    for(const registry of [[],[price,price],[{...price,usageRateVersionId:"other"}],[{...price,shape:video}]])expect(()=>deriveReviewedImageSettlementQuote({...input,registry})).toThrow();
    expect(()=>resolveReviewedImageSettlementQuote(input)).toThrow("PRICE_NOT_REVIEWED");
  });
});

describe("reviewed media readiness",()=>{
  const priced={...review,effectiveUntil:"2026-12-09T00:00:00Z",usageRateVersionId:OPENAI_IMAGE_USAGE_RATE_VERSION};
  it("does not advertise the empty runtime registry",()=>{
    expect(hasReviewedMediaPrice("image",image.model,now)).toBe(false);
    expect(hasReviewedMediaPrice("video",video.model,now)).toBe(false);
  });
  it("requires an exact model, fresh unambiguous quote and reviewed usage rate",()=>{
    expect(hasReviewedMediaPrice("image",image.model,now,[priced])).toBe(true);
    expect(hasReviewedMediaPrice("image","other",now,[priced])).toBe(false);
    expect(hasReviewedMediaPrice("image",image.model,now,[review])).toBe(false);
    expect(hasReviewedMediaPrice("image",image.model,now,[priced,priced])).toBe(false);
    expect(hasReviewedMediaPrice("image",image.model,new Date("2026-12-09T00:00:00Z"),[priced])).toBe(false);
  });
});


describe("explicit local image risk budget",()=>{
  const date=new Date("2026-12-03T01:22:00Z");
  const shape={kind:"image",provider:"openai",model:"gpt-image-2.5-flare-2026-09-08",quality:"medium",background:"opaque",hasReference:false,aspectRatio:"1:1"} as const;
  it("binds three separate shapes to the approved reservation and resolves historical settlement",()=>{
    const versions=new Set<string>();
    for(const aspectRatio of ["1:1","3:2","2:3"] as const){
      const s={...shape,aspectRatio};const q=deriveLocalImageRiskBudgetQuote(s,date);
      expect(q).toMatchObject({maximumUnits:"10000",maximumCostUsdNano:"50000000"});versions.add(q.pricingVersionId);
      expect(resolveReviewedImageSettlementQuote({pricingVersionId:q.pricingVersionId,shape:s,createdAt:date})).toEqual(q);
      expect(()=>resolveReviewedImageSettlementQuote({pricingVersionId:q.pricingVersionId,shape:{...s,quality:"high"},createdAt:date})).toThrow();
    }
    expect(versions.size).toBe(3);
    expect(()=>deriveLocalImageRiskBudgetQuote({...shape,hasReference:true},date)).toThrow();
    expect(()=>deriveLocalImageRiskBudgetQuote(shape,new Date("2026-12-10"))).toThrow("MEDIA_BILLING_PRICE_STALE");
  });
  it("does not admit a new generation using a historical risk-budget quote",()=>{
    expect(()=>resolveReviewedMediaQuote(shape,date)).toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
    expect(hasReviewedMediaPrice("image",shape.model,date)).toBe(false);
  });
});
