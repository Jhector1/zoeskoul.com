import {describe,expect,it} from "vitest";
import {AiJsonIncompleteResponseError,AiJsonResponseRejectedError,createOpenAiJsonTransport} from "./openai";

const request={system:"JSON only",user:"List files",schemaName:"AgentAction",maxOutputTokens:4096,
  responseJsonSchema:{type:"object",additionalProperties:false,properties:{ok:{type:"boolean"}},required:["ok"]}};

describe("V12K10G OpenAI response completeness",()=>{
  it("rejects HTTP 200 incomplete output before returning text to the paid agent",async()=>{
    const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"test-key",
      fetchImpl:async()=>({ok:true,status:200,async text(){return JSON.stringify({
        id:"resp-incomplete",status:"incomplete",incomplete_details:{reason:"max_output_tokens"},
        service_tier:"default",output_text:'{"ok":',
      });}})});
    await expect(transport.generateJsonText(request)).rejects.toThrow("AI_JSON_RESPONSE_INCOMPLETE");
  });
  it("retains terminal receipt and usage but never returns incomplete text",async()=>{
    const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"test-key",
      fetchImpl:async()=>({ok:true,status:200,headers:{get:()=>"req-test"},async text(){return JSON.stringify({
        id:"resp-incomplete",status:"incomplete",incomplete_details:{reason:"max_output_tokens"},
        service_tier:"default",output_text:"PRIVATE_PARTIAL",usage:{input_tokens:100,output_tokens:4096,
          input_tokens_details:{cached_tokens:0,cache_write_tokens:0},output_tokens_details:{reasoning_tokens:4000}}
      });}})});
    const result=await transport.generateJsonText(request).catch(error=>error);
    expect(result).toBeInstanceOf(AiJsonIncompleteResponseError);
    expect(result).toMatchObject({incompleteReason:"max_output_tokens",receipt:{usage:{inputTokens:100,outputTokens:4096},metadata:{providerResponseId:"resp-incomplete",providerHttpRequestId:"req-test",serviceTier:"default"}}});
    expect(JSON.stringify(result)).not.toContain("PRIVATE_PARTIAL");
    expect(result.receipt).not.toHaveProperty("text");
  });
  it("rejects failed or still in-progress provider output",async()=>{
    for (const status of ["failed","in_progress"]){
      const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"test-key",
        fetchImpl:async()=>({ok:true,status:200,async text(){return JSON.stringify({
          id:"resp-unknown",status,output_text:'{"ok":true}',
        });}})});
      await expect(transport.generateJsonText(request)).rejects.toThrow("AI_JSON_RESPONSE_NOT_COMPLETED");
    }
  });
  it("accepts completed provider output while retaining its response identity",async()=>{
    const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"test-key",
      fetchImpl:async()=>({ok:true,status:200,async text(){return JSON.stringify({
        id:"resp-complete",status:"completed",service_tier:"default",output_text:'{"ok":true}',
      });}})});
    const output=await transport.generateJsonText(request);
    expect(output.text).toBe('{"ok":true}');
    expect(output.metadata.providerResponseId).toBe("resp-complete");
  });
  it("assembles multiple text blocks from exactly one completed message",async()=>{
    const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"test-key",
      fetchImpl:async()=>({ok:true,status:200,async text(){return JSON.stringify({
        id:"resp-fragments",status:"completed",service_tier:"default",
        output:[{type:"message",content:[
          {type:"output_text",text:'{"ok":'},
          {type:"output_text",text:"true}"},
        ]}],
      });}})});
    expect((await transport.generateJsonText(request)).text).toBe('{"ok":true}');
  });
  it("rejects multiple messages or inconsistent aggregate text without concatenating them",async()=>{
    for (const payload of [{
      id:"resp-many",status:"completed",service_tier:"default",
      output:[
        {type:"message",content:[{type:"output_text",text:'{"first":true}'}]},
        {type:"message",content:[{type:"output_text",text:'{"ok":true}'}]},
      ],
    },{
      id:"resp-mismatch",status:"completed",service_tier:"default",output_text:'{"ok":true}',
      output:[{type:"message",content:[{type:"output_text",text:'{"ok":false}'}]}],
    }]) {
      const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"test-key",
        fetchImpl:async()=>({ok:true,status:200,async text(){return JSON.stringify(payload);}})});
      const error=await transport.generateJsonText(request).catch(value=>value);
      expect(error).toBeInstanceOf(AiJsonResponseRejectedError);
      expect(error.receipt).not.toHaveProperty("text");
    }
  });
});


describe("explicit Responses API output phases",()=>{
  const finalText='{"ok":true}';
  const commentaryText='Intermediate update: do not execute.';
  const message=(phase:string,text:string)=>({type:"message",phase,role:"assistant",status:"completed",content:[{type:"output_text",text}]});
  const commentary=message("commentary",commentaryText), final=message("final_answer",finalText);
  const invoke=(output:unknown[],aggregate?:string,status="completed")=>createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"test-key",
    fetchImpl:async()=>({ok:true,status:200,async text(){return JSON.stringify({id:"resp-phased",status,service_tier:"default",output,
      ...(aggregate===undefined?{}:{output_text:aggregate}),usage:{input_tokens:100,output_tokens:200}});}})}).generateJsonText(request);
  for(const aggregate of [undefined,finalText,commentaryText+finalText]) {
    it(`extracts only the explicitly marked final answer (${aggregate===undefined?"no aggregate":aggregate===finalText?"final aggregate":"full aggregate"})`,async()=>{
      const output=await invoke([commentary,final],aggregate);
      expect(output.text).toBe(finalText);
      expect(output.metadata.commentary).toBe(commentaryText);
      expect(output.usage).toMatchObject({inputTokens:100,outputTokens:200});
    });
  }
  it("accepts a single explicitly final message without commentary",async()=>{
    const result=await invoke([final]);expect(result.text).toBe(finalText);
    expect(result.metadata.commentary).toBeUndefined();
  });
  it("exposes only the latest completed commentary, not final code or private reasoning",async()=>{
    const latest="I will implement the restaurant menu.";
    const result=await invoke([{type:"reasoning",content:[{type:"output_text",text:"PRIVATE_REASONING"}]},
      commentary,message("commentary",latest),message("commentary","   "),final]);
    expect(result.metadata.commentary).toBe(latest);
    expect(result.text).toBe(finalText);
    expect(JSON.stringify(result.metadata)).not.toContain("PRIVATE_REASONING");
    expect((await invoke([message("commentary","x".repeat(1000)),final])).metadata.commentary).toBe("x".repeat(800));
  });
  it("accepts multiple explicitly classified commentary messages, even JSON-shaped commentary",async()=>{
    expect((await invoke([commentary,message("commentary",'{"ok":false}'),final])).text).toBe(finalText);
  });
  const rejected:[string,unknown[],string|undefined][]=[
    ["two finals",[final,final],undefined],
    ["commentary without final",[commentary],undefined],
    ["unclassified companion",[message("unknown",commentaryText),final],undefined],
    ["phase missing",[{...commentary,phase:undefined},final],undefined],
    ["commentary after final",[final,commentary],undefined],
    ["refusal in commentary",[{...commentary,content:[{type:"refusal",refusal:"PRIVATE_REFUSAL"}]},final],undefined],
    ["refusal in final",[commentary,{...final,content:[{type:"refusal",refusal:"PRIVATE_REFUSAL"}]}],undefined],
    ["incomplete message",[commentary,{...final,status:"incomplete"}],undefined],
    ["incorrect role",[{...commentary,role:"user"},final],undefined],
    ["empty final",[commentary,message("final_answer"," ")],undefined],
    ["inconsistent aggregate",[commentary,final],'{"ok":false}'],
  ];
  for(const [label,output,aggregate] of rejected)it(`rejects ${label} without returning source`,async()=>{
    const error=await invoke(output,aggregate).catch(value=>value);
    expect(error).toBeInstanceOf(AiJsonResponseRejectedError);
    expect(error.receipt).not.toHaveProperty("text");
    expect(error.receipt.metadata.commentary).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain("PRIVATE_REFUSAL");
  });
});
