import {Buffer} from "node:buffer";
import {describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {createZoeGeminiVideoProvider,ZOE_GEMINI_VIDEO_MODEL} from "@zoeskoul/ai-core/zoeGeminiVideoGeneration";
import type {ZoeVideoGenerationRequest} from "./zoeMediaGenerationProvider";
const request:ZoeVideoGenerationRequest={kind:"video",prompt:"A moving camera",aspectRatio:"16:9",durationSeconds:5,resolution:"720p"};
const id="v1_fixture";
const reply=(status="in_progress",extra:Record<string,unknown>={})=>({id,model:ZOE_GEMINI_VIDEO_MODEL,object:"interaction",status,...extra});
// Header fixture only, not a playable video. Full inspection is downstream.
const mp4=Buffer.from("000000106674797069736f6d00000000","hex");
const output=(data=mp4.toString("base64"))=>({steps:[{type:"model_output",content:[{type:"video",mime_type:"video/mp4",data}]}]});
function setup(value:unknown=reply()){
  const fetchImpl=vi.fn<typeof fetch>(async()=>Response.json(value));
  return {fetchImpl,provider:createZoeGeminiVideoProvider({apiKey:"test-key",model:ZOE_GEMINI_VIDEO_MODEL,fetchImpl})};
}
describe("Omni video provider boundary (mocked transport)",()=>{
  it("dispatches once, pins model and returns only a resumable ID",async()=>{
    const {provider,fetchImpl}=setup();expect(await provider.start(request)).toEqual({state:"pending",providerJobId:id});
    const [url,init]=fetchImpl.mock.calls[0]!;expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(init).toMatchObject({method:"POST",redirect:"error",headers:{"x-goog-api-key":"test-key"}});
    expect(JSON.parse(String(init?.body))).toEqual({model:ZOE_GEMINI_VIDEO_MODEL,input:request.prompt,background:true,store:true,response_format:{type:"video",aspect_ratio:"16:9",duration:"5s",resolution:"720p",delivery:"uri"}});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("preserves a 360p request in the provider payload",async()=>{
    const {provider,fetchImpl}=setup();await provider.start({...request,resolution:"360p"});
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body))).toMatchObject({response_format:{resolution:"360p",duration:"5s"}});
  });
  it("passes verified reference bytes and exact orientation/duration",async()=>{
    const {provider,fetchImpl}=setup();const bytes=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);bytes.writeUInt32BE(13,8);bytes.write("IHDR",12);
    await provider.start({...request,aspectRatio:"9:16",durationSeconds:10,reference:{mimeType:"image/png",bytes}});
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body))).toMatchObject({input:[{type:"image",mime_type:"image/png",data:bytes.toString("base64")},{type:"text",text:request.prompt}],response_format:{aspect_ratio:"9:16",duration:"10s"}});
  });
  it("returns an ID even when create has already completed",async()=>{
    const {provider}=setup(reply("completed",output()));expect(await provider.start(request)).toEqual({state:"pending",providerJobId:id});
  });
  it("polls without another POST and decodes model output only",async()=>{
    const {provider,fetchImpl}=setup(reply("completed",output()));expect(await provider.poll!(id)).toMatchObject({state:"completed",media:{mimeType:"video/mp4",bytes:mp4},providerEvidence:{provider:"gemini",model:ZOE_GEMINI_VIDEO_MODEL,responseId:id}});
    expect(fetchImpl.mock.calls[0]![0]).toBe(`https://generativelanguage.googleapis.com/v1beta/interactions/${id}`);expect(fetchImpl.mock.calls[0]![1]?.method).toBe("GET");
  });
  it("reads completed usage with one GET and no video download",async()=>{
    const usage={total_input_tokens:42,total_output_tokens:28960};
    const {provider,fetchImpl}=setup(reply("completed",{...output(),usage}));
    expect(await provider.inspectCompletedUsage(id)).toEqual(usage);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![1]?.method).toBe("GET");
    fetchImpl.mockResolvedValueOnce(Response.json(reply("in_progress",{usage})));
    await expect(provider.inspectCompletedUsage(id)).rejects.toThrow("MEDIA_INVALID_OUTPUT");
    fetchImpl.mockResolvedValueOnce(Response.json({...reply("completed",{usage}),id:"v1_other"}));
    await expect(provider.inspectCompletedUsage(id)).rejects.toThrow("MEDIA_INVALID_OUTPUT");
  });
  const fileUrl="https://generativelanguage.googleapis.com/v1beta/files/abc-123:download?alt=media";
  const uriOutput=(uri:string)=>({steps:[{type:"model_output",content:[{type:"video",mime_type:"video/mp4",uri}]}]});
  it("persists provider completion before requesting the media URI",async()=>{
    const {provider,fetchImpl}=setup(reply("completed",uriOutput(fileUrl)));
    const observed=vi.fn(async()=>{expect(fetchImpl).toHaveBeenCalledTimes(1);});
    fetchImpl.mockResolvedValueOnce(Response.json(reply("completed",uriOutput(fileUrl))));
    fetchImpl.mockResolvedValueOnce(new Response(new Uint8Array(mp4),{headers:{"content-type":"video/mp4"}}));
    expect((await provider.poll!(id,undefined,observed)).state).toBe("completed");
    expect(observed).toHaveBeenCalledTimes(1);expect(fetchImpl).toHaveBeenCalledTimes(2);
    const pending=setup();await pending.provider.poll!(id,undefined,observed);expect(observed).toHaveBeenCalledTimes(1);
  });
  it.each([fileUrl,"https://generativelanguage.googleapis.com/v1beta/files/abc-123"])("recovers URI delivery using only scoped GETs",async uri=>{
    const {provider,fetchImpl}=setup(reply("completed",uriOutput(uri)));
    fetchImpl.mockResolvedValueOnce(Response.json(reply("completed",uriOutput(uri))));
    fetchImpl.mockResolvedValueOnce(new Response(new Uint8Array(mp4),{headers:{"content-type":"video/mp4"}}));
    expect(await provider.poll!(id)).toMatchObject({state:"completed",media:{mimeType:"video/mp4",bytes:mp4},providerEvidence:{provider:"gemini",model:ZOE_GEMINI_VIDEO_MODEL,responseId:id}});
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1]).toMatchObject([fileUrl,{method:"GET",redirect:"error",headers:{"x-goog-api-key":"test-key"}}]);
  });
  it.each(["https://generativelanguage.googleapis.com.evil.test/v1beta/files/abc-123:download?alt=media",
    "https://generativelanguage.googleapis.com/v1beta/files/abc-123:download?alt=media&key=secret",
    "https://generativelanguage.googleapis.com/v1beta/files/../interactions/abc-123",
    "http://generativelanguage.googleapis.com/v1beta/files/abc-123",
    "https://evil.test@googleapis.com/v1beta/files/abc-123"])("rejects untrusted download URI %#",async uri=>{
    const {provider,fetchImpl}=setup(reply("completed",uriOutput(uri)));
    await expect(provider.poll!(id)).rejects.toThrow("MEDIA_INVALID_OUTPUT");expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it.each([()=>new Response("not mp4",{headers:{"content-type":"video/mp4"}}),
    ()=>new Response(new Uint8Array(mp4),{headers:{"content-type":"text/html"}}),
    ()=>new Response(new Uint8Array(mp4),{headers:{"content-type":"video/mp4","content-length":String(21*1024*1024)}})])("rejects unsafe download %#",async response=>{
    const {provider,fetchImpl}=setup(reply("completed",uriOutput(fileUrl)));
    fetchImpl.mockResolvedValueOnce(Response.json(reply("completed",uriOutput(fileUrl))));fetchImpl.mockResolvedValueOnce(response());
    await expect(provider.poll!(id)).rejects.toThrow("MEDIA_INVALID_OUTPUT");expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("does not follow a redirect or submit another generation",async()=>{
    const {provider,fetchImpl}=setup(reply("completed",uriOutput(fileUrl)));
    fetchImpl.mockResolvedValueOnce(Response.json(reply("completed",uriOutput(fileUrl))));
    fetchImpl.mockResolvedValueOnce(new Response(null,{status:302,headers:{location:"https://evil.test"}}));
    await expect(provider.poll!(id)).rejects.toThrow("MEDIA_PROVIDER_OUTCOME_UNKNOWN");expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it.each(["failed","cancelled"])("handles terminal %s",async status=>{const {provider}=setup(reply(status));expect(await provider.poll!(id)).toMatchObject({state:"failed"});});
  it("normalizes plural errors and preserves terminal dispatch identity without leaking provider text",async()=>{
    const {provider,fetchImpl}=setup(reply("failed",{errors:[{code:"RESOURCE_EXHAUSTED",message:"private prompt"}]}));
    expect(await provider.start(request)).toEqual({state:"failed",reason:"resource_exhausted",providerJobId:id});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await provider.poll!(id)).toEqual({state:"failed",reason:"resource_exhausted",providerJobId:id});
    expect(fetchImpl.mock.calls[1]?.[1]?.method).toBe("GET");
  });
  it("does not infer quota failure from untrusted provider messages or unknown codes",async()=>{
    const {provider}=setup(reply("failed",{errors:[null,{code:"private",message:"RESOURCE_EXHAUSTED"}]}));
    expect(await provider.poll!(id)).toEqual({state:"failed",reason:"provider_failed",providerJobId:id});
  });
  it("retains in-progress ID",async()=>{const {provider}=setup();expect(await provider.poll!(id)).toEqual({state:"pending",providerJobId:id});});
  it.each([{durationSeconds:15},{resolution:"4k"},{prompt:" "},{aspectRatio:"1:1"},{reference:{mimeType:"image/png",bytes:Buffer.alloc(33)}}])("rejects invalid request %# before transport",async change=>{const {provider,fetchImpl}=setup();await expect(provider.start({...request,...change} as ZoeVideoGenerationRequest)).rejects.toThrow("MEDIA_INVALID_REQUEST");expect(fetchImpl).not.toHaveBeenCalled();});
  it("rejects a provider URL as a poll identifier",async()=>{const {provider,fetchImpl}=setup();await expect(provider.poll!("https://evil.test")).rejects.toThrow("MEDIA_INVALID_REQUEST");expect(fetchImpl).not.toHaveBeenCalled();});
  it.each([reply("completed",{...output(),id:"v1_other"}),reply("completed",output("bad=")),reply("completed",{steps:[{type:"model_output",content:[{type:"video",mime_type:"video/mp4",uri:"https://evil.test"}]}]}),reply("completed",{steps:[{type:"user_input",content:[{type:"video",mime_type:"video/mp4",data:mp4.toString("base64")}]}]}),reply("requires_action"),reply("completed",{...output(),model:"other"})])("rejects untrusted output %#",async value=>{const {provider,fetchImpl}=setup(value);await expect(provider.poll!(id)).rejects.toThrow("MEDIA_INVALID_OUTPUT");expect(fetchImpl).toHaveBeenCalledTimes(1);});
  it("never retries ambiguous dispatch",async()=>{const {provider,fetchImpl}=setup();fetchImpl.mockRejectedValueOnce(Error("secret"));await expect(provider.start(request)).rejects.toThrow("MEDIA_PROVIDER_OUTCOME_UNKNOWN");expect(fetchImpl).toHaveBeenCalledTimes(1);});
  it("rejects oversized streamed responses even without length header",async()=>{const {provider,fetchImpl}=setup();let cancelled=false;fetchImpl.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({pull(c){c.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;}})));await expect(provider.poll!(id)).rejects.toThrow("MEDIA_INVALID_OUTPUT");expect(cancelled).toBe(true);});
  it("rejects a pre-aborted call",async()=>{const {provider,fetchImpl}=setup();const c=new AbortController();c.abort();await expect(provider.start(request,c.signal)).rejects.toThrow("MEDIA_INVALID_REQUEST");expect(fetchImpl).not.toHaveBeenCalled();});
});
