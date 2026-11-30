import { createHash } from "node:crypto";
import { splitDetachedTanstackBuildRequest } from "@zoeskoul/build-executor-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertCurrentTanstackSavedSourceAtZoeBuild, resolveCurrentDetachedTanstackSavedSourceAtZoeBuild } from "./tanstackSavedSourceAuthorityClient.js";

const endpoint = "https://zoebuild.example.test/api/internal/build/preview-source-authority";
const secret = "s".repeat(40);
const actor = `u:${"a".repeat(64)}`;
const request = {
  protocolVersion:1 as const,operation:"production-build" as const,
  buildProjectId:"build-1",sourceVersion:8,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
  files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lock"}],
};

const invoke = (fetchImpl: typeof fetch, overrides: Record<string,unknown>={}) =>
  assertCurrentTanstackSavedSourceAtZoeBuild(actor, request, {
    endpoint,secret,fetchImpl,...overrides,
  });

describe("Phase 4B Runner-to-ZoeBuild source authority client", () => {
  it("sends full saved-source candidate and private secret to the expected endpoint", async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ok:true}), {status:200}));
    await expect(invoke(mockFetch as typeof fetch)).resolves.toBeUndefined();
    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0] as unknown as [string,RequestInit];
    expect(url).toBe(endpoint);
    expect(init).toMatchObject({method:"POST",redirect:"error",cache:"no-store"});
    expect(JSON.parse(String(init.body))).toEqual({actorKey:actor,request});
    expect((init.headers as Record<string,string>)["x-zoebuild-preview-authority"]).toBe(secret);
  });
  it("fails closed on stale revision and server outage", async () => {
    for (const status of [403,409,503])
      await expect(invoke(vi.fn(async () => new Response('{"ok":false}',{status})) as typeof fetch)).rejects.toThrow("rejected");
    await expect(invoke(vi.fn(async () => {throw new Error("network error")}) as typeof fetch)).rejects.toThrow("rejected");
    await expect(invoke(vi.fn(async () => new Response('{"ok":false}',{status:200})) as typeof fetch)).rejects.toThrow("rejected");
  });
  it("rejects unconfigured, untrusted or malformed authority URL before sending", async () => {
    const network = vi.fn();
    for (const unsafe of ["file:///tmp/read", "https://evil.test/path", "https://user:pw@example.test/api/internal/build/preview-source-authority", "https://example.test/api/internal/build/preview-source-authority?key=1"])
      await expect(invoke(network as typeof fetch,{endpoint:unsafe})).rejects.toThrow("endpoint");
    await expect(invoke(network as typeof fetch,{secret:"short"})).rejects.toThrow("not configured");
    expect(network).not.toHaveBeenCalled();
  });
});

const bytes=Buffer.alloc(2_592_859,17);
const source={...request,binaryFiles:[{path:"public/videos/video.mp4",mimeType:"video/mp4" as const,encoding:"base64" as const,sizeBytes:bytes.length,
  checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`,data:bytes.toString("base64")}]};
const detached=splitDetachedTanstackBuildRequest(source).request;
const raw=(body:Uint8Array,length=bytes.length)=>new Response(new Uint8Array(body),{headers:{"content-type":"application/octet-stream","content-length":String(length)}});
const read=(fetchImpl:typeof fetch,input:unknown=detached)=>resolveCurrentDetachedTanstackSavedSourceAtZoeBuild(actor,input,{endpoint,secret,fetchImpl});
afterEach(()=>vi.unstubAllEnvs());
describe("Detached saved-source network client",()=>{
  it("sends only the manifest and reconstructs exact bytes",async()=>{
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","true");
    const mock=vi.fn(async()=>raw(bytes));
    const result=await read(mock as typeof fetch);
    expect(result.binaryFiles?.[0]?.data===source.binaryFiles[0]?.data).toBe(true);
    const [url,init]=mock.mock.calls[0] as unknown as [string,RequestInit];
    expect(url).toBe(endpoint);
    expect(JSON.parse(String(init.body))).toEqual({actorKey:actor,request:detached,detachedMedia:"read"});
    expect(init.redirect).toBe("error");
    expect(String(init.body).length).toBeLessThan(2000);
  });
  it("re-attests resolved immutable media without sending raw bytes or inline base64",async()=>{
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","true");
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_PREVIEW_START_ENABLED","true");
    const resolved=await read(vi.fn(async()=>raw(bytes)) as typeof fetch);
    const mock=vi.fn(async()=>Response.json({ok:true}));
    await assertCurrentTanstackSavedSourceAtZoeBuild(actor,resolved,{endpoint,secret,fetchImpl:mock as typeof fetch});
    const [,init]=mock.mock.calls[0] as unknown as [string,RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({actorKey:actor,request:detached,detachedMedia:"attest"});
    expect(String(init.body).length).toBeLessThan(2000);
    await expect(assertCurrentTanstackSavedSourceAtZoeBuild(actor,resolved,{endpoint,secret,
      fetchImpl:vi.fn(async()=>Response.json({ok:false},{status:409})) as typeof fetch})).rejects.toThrow("rejected");
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_PREVIEW_START_ENABLED","false");
    mock.mockClear();
    await expect(assertCurrentTanstackSavedSourceAtZoeBuild(actor,resolved,{endpoint,secret,fetchImpl:mock as typeof fetch})).rejects.toThrow("disabled");
    expect(mock).not.toHaveBeenCalled();
  });
  it("rejects disabled operation or malformed manifest before network",async()=>{
    const mock=vi.fn();
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","false");
    await expect(read(mock as typeof fetch)).rejects.toThrow("disabled");
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","true");
    await expect(read(mock as typeof fetch,{...detached,extra:"bad"})).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
  });
  it("rejects errors, incorrect headers, short/long streams and checksum mismatch",async()=>{
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED","true");
    for (const response of [new Response("denied",{status:409}),raw(bytes,1),raw(bytes.subarray(0,5)),raw(Buffer.alloc(bytes.length+1)),raw(Buffer.alloc(bytes.length,18))])
      await expect(read(vi.fn(async()=>response) as typeof fetch)).rejects.toThrow();
  });
});
