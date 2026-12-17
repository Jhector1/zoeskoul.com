import {describe,it,expect} from "vitest";
import {reviewOpenAiImageUsage} from "./openAiImageUsageReview";
const model="gpt-image-2.5-flare-2026-09-08";
const usage={total_tokens:1300,input_tokens:300,output_tokens:1000,input_tokens_details:{text_tokens:100,image_tokens:200}};
describe("direct Images API usage",()=>{
  it("prices each input modality and image output without a cache discount",()=>{
    expect(reviewOpenAiImageUsage(model,usage)).toEqual({costUsdNano:"32100000",creditUnits:"6420"});
    expect(reviewOpenAiImageUsage(model,{...usage,output_tokens_details:{image_tokens:1000,text_tokens:0}})).toEqual(reviewOpenAiImageUsage(model,usage));
  });
  it("refuses incomplete, negative or inconsistent usage",()=>{
    for(const value of [null,{...usage,input_tokens_details:undefined},{...usage,total_tokens:1301},{...usage,input_tokens:299},{...usage,output_tokens:-1},{...usage,input_tokens_details:{text_tokens:100}},{...usage,input_tokens_details:{text_tokens:100,image_tokens:200,cached_tokens:1}},{...usage,output_tokens_details:{image_tokens:999,text_tokens:1}}])expect(()=>reviewOpenAiImageUsage(model,value)).toThrow();
    expect(()=>reviewOpenAiImageUsage("other",usage)).toThrow("MODEL_MISMATCH");
  });
});
