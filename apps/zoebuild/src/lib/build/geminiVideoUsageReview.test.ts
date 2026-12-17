import {describe,it,expect} from "vitest";
import {reviewGeminiVideoUsage} from "./geminiVideoUsageReview";
const model="gemini-omni-1.2-flash";
// Synthetic completion of the observed aggregates; not a real usage receipt.
const fixture={total_tokens:30437,total_input_tokens:1141,total_output_tokens:28960,total_thought_tokens:336,total_cached_tokens:0,total_tool_use_tokens:0,output_tokens_by_modality:[{modality:"video",tokens:28960}]};
describe("Gemini video usage review only",()=>{
  it("prices verified disjoint video, input and thought counts",()=>{
    expect(reviewGeminiVideoUsage(model,fixture)).toEqual({costUsdNano:"352255500",creditUnits:"70452"});
  });
  it("does not infer missing modality or thought counts",()=>{
    for(const key of ["output_tokens_by_modality","total_thought_tokens","total_cached_tokens","total_tool_use_tokens"]){
      expect(()=>reviewGeminiVideoUsage(model,{...fixture,[key]:undefined})).toThrow("MEDIA_REVIEW_USAGE_INCOMPLETE");
    }
  });
  it("rejects totals that do not reconcile",()=>{
    expect(()=>reviewGeminiVideoUsage(model,{...fixture,total_tokens:30436})).toThrow("MEDIA_REVIEW_USAGE_TOTAL_MISMATCH");
    expect(()=>reviewGeminiVideoUsage(model,{...fixture,output_tokens_by_modality:[{modality:"video",tokens:1}]})).toThrow("MEDIA_REVIEW_USAGE_TOTAL_MISMATCH");
  });
  it("rejects unsupported modalities, caching, tools, duplicate counts and models",()=>{
    for(const change of [{total_cached_tokens:1},{total_tool_use_tokens:1},{output_tokens_by_modality:[{modality:"audio",tokens:28960}]},{output_tokens_by_modality:[{modality:"video",tokens:14480},{modality:"video",tokens:14480}]}]){
      expect(()=>reviewGeminiVideoUsage(model,{...fixture,...change})).toThrow("MEDIA_REVIEW_USAGE_UNSUPPORTED");
    }
    expect(()=>reviewGeminiVideoUsage("other",fixture)).toThrow("MEDIA_REVIEW_MODEL_MISMATCH");
  });
});
