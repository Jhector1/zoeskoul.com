import {describe,expect,it} from "vitest";
import {createOpenAiJsonTransport} from "./openai";
const complete = {id:"resp_real123",output:[{type:"reasoning",summary:[{type:"summary_text",text:"The site needs a new standalone page."}]},
  {type:"message",content:[{type:"output_text",text:'{"summary":"Made page","edits":[]}'}]}],
  usage:{input_tokens:10,output_tokens:40,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:5}}};
const sse = [
  `event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({type:"response.reasoning_summary_text.delta",delta:"The site needs a "})}\n\n`,
  `event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({type:"response.reasoning_summary_text.delta",delta:"new standalone page."})}\n\n`,
  `event: response.completed\ndata: ${JSON.stringify({type:"response.completed",response:complete})}\n\n`,
].join("");

describe("OpenAI authentic reasoning summaries",()=>{
  it("requests summary and streams only provider-supplied summary events",async()=>{
    let body:Record<string,unknown>={};
    const transport=createOpenAiJsonTransport({model:"gpt-5.2",apiKey:"test-key",fetchImpl:async(_url,init)=>{
      body=JSON.parse(init?.body??"{}");const bytes=new TextEncoder().encode(sse);
      return {ok:true,status:200,async text(){throw Error("not JSON response")},
        body:new ReadableStream({start(controller){controller.enqueue(bytes.slice(0,40));controller.enqueue(bytes.slice(40));controller.close();}})};
    }});
    const deltas:string[]=[];
    const result=await transport.generateJsonText({system:"test",user:"new page",schemaName:"Page",
      requestReasoningSummary:true,onReasoningSummaryDelta:delta=>deltas.push(delta)});
    expect(body.stream).toBe(true);
    expect(body.reasoning).toEqual({summary:"auto"});
    expect(deltas).toEqual(["The site needs a ","new standalone page."]);
    expect(result.metadata.reasoningSummary).toBe("The site needs a new standalone page.");
    expect(result.text).toContain('"Made page"');
  });
  it("does not enable summary request for nonreasoning models",async()=>{
    let body:Record<string,unknown>={};
    const transport=createOpenAiJsonTransport({model:"gpt-4.1-mini",apiKey:"test-key",fetchImpl:async(_url,init)=>{
      body=JSON.parse(init?.body??"{}");const bytes=new TextEncoder().encode(sse);
      return {ok:true,status:200,async text(){return ""},body:new ReadableStream({start(c){c.enqueue(bytes);c.close();}})};
    }});
    await transport.generateJsonText({system:"test",user:"page",schemaName:"Page",
      requestReasoningSummary:true,onReasoningSummaryDelta:()=>{}});
    expect(body).not.toHaveProperty("reasoning");
  });
  it("refuses missing completion instead of inventing reasoning",async()=>{
    const transport=createOpenAiJsonTransport({model:"gpt-5.2",apiKey:"test-key",fetchImpl:async()=>{
      const bytes=new TextEncoder().encode('event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"Partial"}\n\n');
      return {ok:true,status:200,async text(){return ""},body:new ReadableStream({start(c){c.enqueue(bytes);c.close();}})};
    }});
    await expect(transport.generateJsonText({system:"test",user:"page",schemaName:"Page",
      requestReasoningSummary:true,onReasoningSummaryDelta:()=>{}})).rejects.toThrow("AI_JSON_STREAM_NO_COMPLETION");
  });
});


describe("GEN7 explicit live commentary",()=>{
  const commentary=(text:string)=>({type:"message",phase:"commentary",role:"assistant",status:"completed",content:[{type:"output_text",text}]});
  const final={type:"message",phase:"final_answer",role:"assistant",status:"completed",content:[{type:"output_text",text:'{"ok":true}'}]};
  const event=(data:object)=>new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`);
  it("delivers completed commentary before final receipt and ignores private/final output",async()=>{
    let stream!:ReadableStreamDefaultController<Uint8Array>;
    let body:any;
    const transport=createOpenAiJsonTransport({model:"gpt-6.1-sol",apiKey:"fixture",fetchImpl:async(_url,init)=>{
      body=JSON.parse(init?.body??"{}");return {ok:true,status:200,async text(){throw Error("not JSON")},body:new ReadableStream({start(c){stream=c;}})};
    }});
    const seen:string[]=[];let signal!:()=>void;const first=new Promise<void>(r=>{signal=r;});
    const work=transport.generateJsonText({system:"s",user:"u",schemaName:"Fixture",onCommentaryMessage:({text})=>{seen.push(text);signal();}});
    await new Promise(r=>setTimeout(r,0));
    stream.enqueue(event({type:"response.output_text.delta",delta:"PRIVATE_OR_FINAL"}));
    stream.enqueue(event({type:"response.output_item.done",output_index:0,item:commentary("Preparing the storefront.")}));
    await first;expect(seen).toEqual(["Preparing the storefront."]);
    stream.enqueue(event({type:"response.output_item.done",output_index:0,item:commentary("Preparing the storefront.")}));
    stream.enqueue(event({type:"response.output_item.done",output_index:2,item:final}));
    stream.enqueue(event({type:"response.completed",response:{...complete,status:"completed",output:[commentary("Preparing the storefront."),commentary("Checking the result."),final]}}));stream.close();
    const result=await work;expect(body.stream).toBe(true);expect(seen).toEqual(["Preparing the storefront.","Checking the result."]);expect(result.text).toBe('{"ok":true}');
  });
  it("preserves a typed incomplete receipt instead of treating partial JSON as success",async()=>{
    const transport=createOpenAiJsonTransport({model:"gpt-6.1-sol",apiKey:"fixture",fetchImpl:async()=>({ok:true,status:200,async text(){return ""},body:new ReadableStream({start(c){c.enqueue(event({type:"response.incomplete",response:{...complete,status:"incomplete",incomplete_details:{reason:"max_output_tokens"}}}));c.close();}})})});
    await expect(transport.generateJsonText({system:"s",user:"u",schemaName:"Fixture",onCommentaryMessage:()=>{}})).rejects.toMatchObject({name:"AiJsonIncompleteResponseError",incompleteReason:"max_output_tokens",receipt:{usage:{inputTokens:10,outputTokens:40}}});
  });
});


describe("GEN9J1 terminal SSE receipts and bounded presentation",()=>{
 const final={type:"message",phase:"final_answer",role:"assistant",status:"completed",content:[{type:"output_text",text:'{"ok":true}'}]};
 const commentary=(text:string)=>({type:"message",phase:"commentary",role:"assistant",status:"completed",content:[{type:"output_text",text}]});
 const completeResponse={...complete,status:"completed",output:[final]};
 const event=(data:object)=>new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`);
 const request={system:"s",user:"u",schemaName:"Fixture",onCommentaryMessage:()=>{}};
 it("returns terminal receipt without waiting for EOF or cancellation",async()=>{
  let cancelCount=0;
  const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"fixture",fetchImpl:async()=>({ok:true,status:200,async text(){return ""},body:new ReadableStream({start(c){c.enqueue(event({type:"response.completed",response:completeResponse}));},cancel(){cancelCount++;return new Promise<void>(()=>{});}})})});
  const result=await transport.generateJsonText(request);
  expect(result.text).toBe('{"ok":true}');expect(result.metadata.providerResponseId).toBe(complete.id);expect(cancelCount).toBe(1);
 });
 it("preserves incomplete usage without waiting for EOF",async()=>{
  const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"fixture",fetchImpl:async()=>({ok:true,status:200,async text(){return ""},body:new ReadableStream({start(c){c.enqueue(event({type:"response.incomplete",response:{...completeResponse,status:"incomplete",incomplete_details:{reason:"max_output_tokens"}}}));}})})});
  await expect(transport.generateJsonText(request)).rejects.toMatchObject({name:"AiJsonIncompleteResponseError",incompleteReason:"max_output_tokens",receipt:{usage:{inputTokens:10,outputTokens:40}}});
 });
 it("retains only original provider identifiers on an interrupted stream",async()=>{
  let reads=0;
  const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"fixture",fetchImpl:async()=>({ok:true,status:200,headers:{get:()=>"req_fixture"},async text(){return ""},body:new ReadableStream({pull(c){if(reads++===0)c.enqueue(event({type:"response.created",response:{id:"resp_fixture"}}));else c.error(new Error("private source must not leak"));}})})});
  await expect(transport.generateJsonText(request)).rejects.toMatchObject({name:"AiJsonOpenAiStreamError",code:"AI_JSON_STREAM_READ_FAILED",evidence:{events:1,providerResponseId:"resp_fixture",providerHttpRequestId:"req_fixture"}});
 });
 it("rejects conflicting provider identities instead of retaining a disputed id",async()=>{
  const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"fixture",fetchImpl:async()=>({ok:true,status:200,async text(){return ""},body:new ReadableStream({start(c){c.enqueue(event({type:"response.created",response:{id:"resp_other"}}));c.enqueue(event({type:"response.completed",response:completeResponse}));c.close();}})})});
  try{await transport.generateJsonText(request);throw Error("unexpected success");}catch(e){expect(e).toMatchObject({code:"AI_JSON_STREAM_IDENTITY_CONFLICT"});expect((e as {evidence?:object}).evidence).not.toHaveProperty("providerResponseId");}
 });
 it("suppresses structured commentary and bounds ordinary updates without changing final output",async()=>{
  const raw=commentary('{"action":"stage","edits":[{"content":"private"}]}');const prose=commentary("x".repeat(1000));const seen:string[]=[];
  const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"fixture",fetchImpl:async()=>({ok:true,status:200,async text(){return ""},body:new ReadableStream({start(c){c.enqueue(event({type:"response.output_item.done",output_index:0,item:raw}));c.enqueue(event({type:"response.output_item.done",output_index:1,item:prose}));c.enqueue(event({type:"response.completed",response:{...completeResponse,output:[raw,prose,final]}}));c.close();}})})});
  const result=await transport.generateJsonText({...request,onCommentaryMessage:({text})=>{seen.push(text);}});
  expect(seen).toEqual(["x".repeat(800)]);expect(result.metadata.commentary).toBe("x".repeat(800));expect(result.text).toBe('{"ok":true}');
 });
 it("does not retry failed presentation callbacks or abandon terminal receipt",async()=>{
  const prose=commentary("Checking source.");let calls=0;
  const transport=createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"fixture",fetchImpl:async()=>({ok:true,status:200,async text(){return ""},body:new ReadableStream({start(c){c.enqueue(event({type:"response.output_item.done",output_index:0,item:prose}));c.enqueue(event({type:"response.output_item.done",output_index:0,item:prose}));c.enqueue(event({type:"response.completed",response:{...completeResponse,output:[prose,final]}}));c.close();}})})});
  expect((await transport.generateJsonText({...request,onCommentaryMessage:()=>{calls++;throw Error("journal failed");}})).text).toBe('{"ok":true}');expect(calls).toBe(1);
 });
});


describe("unbounded cumulative SSE traffic with bounded individual frames",()=>{
 const encoder=new TextEncoder();
 const frame=(value:object)=>`data: ${JSON.stringify(value)}\n\n`;
 const receipt={...complete,status:"completed",output:[{type:"message",phase:"final_answer",role:"assistant",status:"completed",content:[{type:"output_text",text:'{"ok":true}'}]}]};
 const created=frame({type:"response.created",response:{id:receipt.id}});
 const terminal=frame({type:"response.completed",response:receipt});
 const request={system:"s",user:"u",schemaName:"Fixture",maxOutputTokens:16384,onCommentaryMessage:()=>{}};
 // Synthetic tiny deltas with repeated SSE metadata, comparable to the
 // BookFlow failure. No external provider call or billing is involved.
 const deltas=Array.from({length:14050},(_,sequence_number)=>frame({type:"response.output_text.delta",sequence_number,item_id:"item_fixture",output_index:0,content_index:0,delta:"x",fixture_metadata:"m".repeat(230)})).join("");
 const transport=(chunks:Uint8Array[])=>createOpenAiJsonTransport({model:"gpt-6-luna",apiKey:"fixture",fetchImpl:async()=>({ok:true,status:200,headers:{get:()=>"req_fixture"},async text(){throw Error("not JSON")},body:new ReadableStream({pull(c){const chunk=chunks.shift();if(chunk)c.enqueue(chunk);else c.close();}})})});
 it("consumes more than four million wire bytes across 14,050 delta events and settles on the actual terminal envelope",async()=>{
  const bytes=encoder.encode(created+deltas+terminal);expect(bytes.length).toBeGreaterThan(4_000_000);
  const chunks:Uint8Array[]=[];for(let i=0;i<bytes.length;i+=4093)chunks.push(bytes.subarray(i,i+4093));
  const result=await transport(chunks).generateJsonText(request);
  expect(result.text).toBe('{"ok":true}');expect(result.metadata.providerResponseId).toBe(receipt.id);expect(result.usage?.outputTokens).toBe(40);
 });
 it("drains many valid frames from a single large chunk before bounding the tail",async()=>{
  const result=await transport([encoder.encode(created+deltas+terminal)]).generateJsonText(request);
  expect(result.text).toBe('{"ok":true}');
 });
 it("preserves incomplete terminal usage even after a long stream",async()=>{
  const incomplete=frame({type:"response.incomplete",response:{...receipt,status:"incomplete",incomplete_details:{reason:"max_output_tokens"}}});
  await expect(transport([encoder.encode(created+deltas+incomplete)]).generateJsonText(request)).rejects.toMatchObject({name:"AiJsonIncompleteResponseError",incompleteReason:"max_output_tokens",receipt:{usage:{inputTokens:10,outputTokens:40}}});
 });
 it("retains identity and fails closed when a long stream has no terminal receipt",async()=>{
  await expect(transport([encoder.encode(created+deltas)]).generateJsonText(request)).rejects.toMatchObject({code:"AI_JSON_STREAM_NO_COMPLETION",evidence:{events:14051,providerResponseId:receipt.id,providerHttpRequestId:"req_fixture"}});
 });
 it("rejects an oversized individual complete frame rather than imposing a total traffic cap",async()=>{
  const oversized=frame({type:"response.output_text.delta",delta:"x".repeat(4_000_000)});
  await expect(transport([encoder.encode(created),encoder.encode(oversized+terminal)]).generateJsonText(request)).rejects.toMatchObject({code:"AI_JSON_STREAM_TOO_LARGE",evidence:{events:1,providerResponseId:receipt.id}});
 });
 it("bounds an oversized unfinished frame without losing the prior response identity",async()=>{
  await expect(transport([encoder.encode(created),encoder.encode("data: "+"x".repeat(4_000_000))]).generateJsonText(request)).rejects.toMatchObject({code:"AI_JSON_STREAM_TOO_LARGE",evidence:{events:1,providerResponseId:receipt.id}});
 });
 it("preserves CRLF framing across chunk boundaries and multibyte characters",async()=>{
  const prose={type:"message",phase:"commentary",role:"assistant",status:"completed",content:[{type:"output_text",text:"Vérification ✓"}]};
  const bytes=encoder.encode((created+frame({type:"response.output_item.done",output_index:0,item:prose})+terminal).replace(/\n/g,"\r\n"));
  const seen:string[]=[];const chunks=Array.from(bytes,byte=>Uint8Array.of(byte));
  const result=await transport(chunks).generateJsonText({...request,onCommentaryMessage:({text})=>{seen.push(text);}});
  expect(result.text).toBe('{"ok":true}');expect(seen).toEqual(["Vérification ✓"]);
 });
});
