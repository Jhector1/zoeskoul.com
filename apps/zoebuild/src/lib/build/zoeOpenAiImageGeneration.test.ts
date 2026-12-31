import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only",()=>({}));
import { createZoeOpenAiImageProvider, ZOE_OPENAI_IMAGE_MODEL } from "@zoeskoul/ai-core/zoeOpenAiImageGeneration";
import type { ZoeImageGenerationRequest } from "./zoeMediaGenerationProvider";
const request: ZoeImageGenerationRequest = {kind:"image",prompt:"A blue square",aspectRatio:"1:1",quality:"medium",background:"opaque"};
// Deliberately a header-only fixture; full decoding belongs to asset ingestion.
function png(width=1024,height=1024) {
  const bytes=Buffer.alloc(33); Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);
  bytes.writeUInt32BE(13,8);bytes.write("IHDR",12);bytes.writeUInt32BE(width,16);bytes.writeUInt32BE(height,20);return bytes;
}
function setup(reply:unknown={data:[{b64_json:png().toString("base64")}],usage:{output_tokens:42}}) {
  const fetchImpl=vi.fn<typeof fetch>(async()=>Response.json(reply));
  const provider=createZoeOpenAiImageProvider({apiKey:"fixture-key",model:ZOE_OPENAI_IMAGE_MODEL,fetchImpl});
  return {provider,fetchImpl};
}
describe("ZoeBuild media image transport (no live provider requests)",()=>{
  it("uses one bounded generation with a pinned model and no redirect",async()=>{
    const {provider,fetchImpl}=setup();
    const result=await provider.start(request);
    expect(result).toMatchObject({state:"completed",media:{mimeType:"image/png",bytes:png()},usage:{output_tokens:42}});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url,init]=fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/images/generations");
    expect(init).toMatchObject({method:"POST",redirect:"error"});
    expect(JSON.parse(String(init?.body))).toMatchObject({model:ZOE_OPENAI_IMAGE_MODEL,n:1,size:"1024x1024",moderation:"auto",output_format:"png"});
  });
  it("keeps only validated original HTTPS response identity for later billing review",async()=>{
    const {provider,fetchImpl}=setup();
    const body={data:[{b64_json:png().toString("base64")}],usage:{output_tokens:42}};
    fetchImpl.mockResolvedValueOnce(Response.json(body,{headers:{"x-request-id":"req_original"}}));
    expect(await provider.start(request)).toMatchObject({providerEvidence:{provider:"openai",model:ZOE_OPENAI_IMAGE_MODEL,responseId:"req_original"}});
    fetchImpl.mockResolvedValueOnce(Response.json(body,{headers:{"x-request-id":"bad id"}}));
    expect(await provider.start(request)).not.toHaveProperty("providerEvidence");
  });
  it("edits owned bytes without accepting a remote reference URL",async()=>{
    const {provider,fetchImpl}=setup();await provider.start({...request,background:"transparent",reference:{mimeType:"image/png",bytes:png()}});
    const [url,init]=fetchImpl.mock.calls[0]!;expect(url).toBe("https://api.openai.com/v1/images/edits");
    const form=init?.body as FormData;expect(form.get("image[]")).toBeInstanceOf(Blob);expect(form.get("background")).toBe("transparent");
  });
  it("rejects unconfigured models before transport",()=>{
    expect(()=>createZoeOpenAiImageProvider({apiKey:"fixture",model:"unreviewed"})).toThrow("MEDIA_PROVIDER_NOT_CONFIGURED");
  });
  it.each([{prompt:" "},{prompt:"x".repeat(4001)},{aspectRatio:"__proto__"},{quality:"auto"},
    {reference:{mimeType:"image/png",bytes:Buffer.alloc(33)}}])("rejects invalid request %#",async(change)=>{
    const {provider,fetchImpl}=setup();await expect(provider.start({...request,...change} as ZoeImageGenerationRequest)).rejects.toThrow("MEDIA_INVALID_REQUEST");expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each([{data:[{url:"https://example.test/private"}]},{data:[]},{data:[{b64_json:"bad="}]},
    {data:[{b64_json:png(1536,1024).toString("base64")}]},{data:[{b64_json:png().toString("base64")},{b64_json:png().toString("base64")}]}])("rejects malformed provider output %#",async(reply)=>{
    const {provider,fetchImpl}=setup(reply);await expect(provider.start(request)).rejects.toThrow("MEDIA_INVALID_OUTPUT");expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("does not retry a network failure or leak a provider exception",async()=>{
    const {provider,fetchImpl}=setup();fetchImpl.mockRejectedValueOnce(Error("fixture-key private prompt"));
    await expect(provider.start(request)).rejects.toThrow("MEDIA_PROVIDER_OUTCOME_UNKNOWN");expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("bounds response size before reading",async()=>{
    const {provider,fetchImpl}=setup();fetchImpl.mockResolvedValueOnce(new Response("{}",{headers:{"content-length":"999999999"}}));
    await expect(provider.start(request)).rejects.toThrow("MEDIA_INVALID_OUTPUT");
  });
  it("bounds streamed responses without relying on content length",async()=>{
    const {provider,fetchImpl}=setup();let cancelled=false;
    fetchImpl.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      pull(controller){controller.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;},
    })));
    await expect(provider.start(request)).rejects.toThrow("MEDIA_INVALID_OUTPUT");expect(cancelled).toBe(true);
  });
  it("does not repeat a rejected provider dispatch",async()=>{
    const {provider,fetchImpl}=setup();fetchImpl.mockResolvedValueOnce(new Response("private",{status:429}));
    await expect(provider.start(request)).rejects.toThrow("MEDIA_PROVIDER_REJECTED");expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("rejects pre-aborted calls without dispatch",async()=>{
    const {provider,fetchImpl}=setup();const c=new AbortController();c.abort();
    await expect(provider.start(request,c.signal)).rejects.toThrow("MEDIA_INVALID_REQUEST");expect(fetchImpl).not.toHaveBeenCalled();
  });
});
