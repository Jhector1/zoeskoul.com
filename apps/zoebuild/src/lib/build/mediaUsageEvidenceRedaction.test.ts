import {describe,it,expect} from "vitest";
import {redactMediaUsageEvidence} from "./mediaUsageEvidenceRedaction";
describe("provider usage evidence redaction",()=>{
  it("retains bounded numeric counts and known modality labels, not private contents",()=>{
    expect(redactMediaUsageEvidence({total_input_tokens:50,output_tokens_details:[{modality:"VIDEO",token_count:123,uri:"private"}],prompt:"private",text:"private",token_count:"secret"})).toEqual({total_input_tokens:50,output_tokens_details:[{modality:"VIDEO",token_count:123}],text:"[omitted]",token_count:"[omitted]"});
  });
  it("retains documented Gemini usage counters and modality breakdowns",()=>{
    const usage={total_tokens:30437,total_input_tokens:1141,total_output_tokens:28960,total_thought_tokens:336,total_cached_tokens:0,total_tool_use_tokens:0,input_tokens_by_modality:[{modality:"text",tokens:1141}],output_tokens_by_modality:[{modality:"video",tokens:28960,uri:"private"}]};
    expect(redactMediaUsageEvidence(usage)).toEqual({...usage,output_tokens_by_modality:[{modality:"video",tokens:28960}]});
  });
  it("does not serialize arbitrary values or unbounded arrays",()=>{
    expect(redactMediaUsageEvidence({token_count:-1,total_tokens:Infinity,output_tokens_details:Array(100).fill({modality:"secret"})})).toEqual({token_count:"[omitted]",total_tokens:"[omitted]",output_tokens_details:Array(16).fill({modality:"[omitted]"})});
  });
});
