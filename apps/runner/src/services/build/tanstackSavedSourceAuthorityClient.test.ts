import {PublicationRuntimeAuthorityTimeout} from "./publicationRuntimeAuthorityBudget.js";
import { createHash } from "node:crypto";
import { splitDetachedTanstackBuildRequest } from "@zoeskoul/build-executor-contracts";
import { describe, expect, it, vi } from "vitest";
import { SavedSourceAuthorityConflict, verifyPreviewStorageAuthority, reportPreviewStorage, SAVED_SOURCE_AUTHORITY_HTTP_MS, assertCurrentTanstackSavedSourceAtZoeBuild, resolveCurrentDetachedTanstackSavedSourceAtZoeBuild, requestStandaloneDevelopmentMigrationAuthority, requestStandaloneDatabaseVerificationAuthority, requestStandaloneDatabaseRuntimeAuthority, DatabaseRuntimeAuthorizationDenied, requestCandidateCommerceAuthority } from "./tanstackSavedSourceAuthorityClient.js";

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
  it("preserves only a trusted HTTP 409 as a typed source conflict",async()=>{
    const reject=(status:number)=>invoke(vi.fn(async()=>new Response('{"ok":false}',{status})) as typeof fetch);
    await expect(reject(409)).rejects.toBeInstanceOf(SavedSourceAuthorityConflict);
    for(const status of [403,503])await expect(reject(status)).rejects.not.toBeInstanceOf(SavedSourceAuthorityConflict);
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
describe("Detached saved-source network client",()=>{
  it("uses a bounded source-specific deadline for both read and attest", async()=>{
    const spy=vi.spyOn(AbortSignal,"timeout");
    try {
      await read(vi.fn(async()=>raw(bytes)) as typeof fetch);
      await invoke(vi.fn(async()=>new Response('{"ok":true}')) as typeof fetch);
      expect(spy.mock.calls).toEqual([[SAVED_SOURCE_AUTHORITY_HTTP_MS],[SAVED_SOURCE_AUTHORITY_HTTP_MS]]);
      expect(SAVED_SOURCE_AUTHORITY_HTTP_MS).toBeGreaterThan(10_000);
    } finally {spy.mockRestore();}
  });
  it("sends only the manifest and reconstructs exact bytes",async()=>{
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
    const resolved=await read(vi.fn(async()=>raw(bytes)) as typeof fetch);
    const mock=vi.fn(async()=>Response.json({ok:true}));
    await assertCurrentTanstackSavedSourceAtZoeBuild(actor,resolved,{endpoint,secret,fetchImpl:mock as typeof fetch});
    const [,init]=mock.mock.calls[0] as unknown as [string,RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({actorKey:actor,request:detached,detachedMedia:"attest"});
    expect(String(init.body).length).toBeLessThan(2000);
    await expect(assertCurrentTanstackSavedSourceAtZoeBuild(actor,resolved,{endpoint,secret,
      fetchImpl:vi.fn(async()=>Response.json({ok:false},{status:409})) as typeof fetch})).rejects.toThrow("rejected");
    mock.mockClear();
    await expect(assertCurrentTanstackSavedSourceAtZoeBuild(actor,resolved,{endpoint,secret:"short",fetchImpl:mock as typeof fetch})).rejects.toThrow("not configured");
    await expect(assertCurrentTanstackSavedSourceAtZoeBuild("service:invalid",resolved,{endpoint,secret,fetchImpl:mock as typeof fetch})).rejects.toThrow("not configured");
    expect(mock).not.toHaveBeenCalled();
  });
  it("rejects invalid authority credentials, actor or malformed manifest before network",async()=>{
    const mock=vi.fn();
    await expect(resolveCurrentDetachedTanstackSavedSourceAtZoeBuild(actor,detached,{endpoint,secret:"short",fetchImpl:mock as typeof fetch})).rejects.toThrow("not configured");
    await expect(resolveCurrentDetachedTanstackSavedSourceAtZoeBuild("service:invalid",detached,{endpoint,secret,fetchImpl:mock as typeof fetch})).rejects.toThrow("not configured");
    await expect(read(mock as typeof fetch,{...detached,extra:"bad"})).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
  });
  it("reconstructs multiple files when transport chunks cross manifest boundaries",async()=>{
    const a = Buffer.from([1,2,3,4,5]);
    const b = Buffer.from([6,7,8,9,10,11,12]);
    const files = [a,b].map((data,index)=>({path:`public/videos/${index}.mp4`,mimeType:"video/mp4" as const,encoding:"base64" as const,sizeBytes:data.length,checksum:`sha256:${createHash("sha256").update(data).digest("hex")}`,data:data.toString("base64")}));
    const multi = splitDetachedTanstackBuildRequest({...request,binaryFiles:files}).request;
    const body = Buffer.concat([a,b]);
    const stream = new ReadableStream<Uint8Array>({start(controller){
      for (const part of [body.subarray(0,2),new Uint8Array(0),body.subarray(2,9),body.subarray(9)]) controller.enqueue(part);
      controller.close();
    }});
    const response = new Response(stream,{headers:{"content-type":"application/octet-stream","content-length":String(body.length)}});
    const result = await read(vi.fn(async()=>response) as typeof fetch,multi);
    expect(result.binaryFiles).toEqual(files);
    expect(response.body?.locked).toBe(false);
  });
  it("rejects trailing bytes in a later chunk after a valid final file",async()=>{
    const stream = new ReadableStream<Uint8Array>({start(controller){
      controller.enqueue(bytes);
      controller.enqueue(Uint8Array.of(1));
      controller.close();
    }});
    const response = new Response(stream,{headers:{"content-type":"application/octet-stream","content-length":String(bytes.length)}});
    await expect(read(vi.fn(async()=>response) as typeof fetch)).rejects.toThrow("exceeds authorized length");
    expect(response.body?.locked).toBe(false);
  });
  it("cancels the response on a corrupt file without consuming the remaining stream",async()=>{
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({start(controller){
      controller.enqueue(Buffer.alloc(bytes.length,18));
    },cancel});
    const response = new Response(stream,{headers:{"content-type":"application/octet-stream","content-length":String(bytes.length)}});
    await expect(read(vi.fn(async()=>response) as typeof fetch)).rejects.toThrow("checksum mismatch");
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body?.locked).toBe(false);
  });
  it("accepts an empty manifest only with an empty response",async()=>{
    const empty = splitDetachedTanstackBuildRequest(request).request;
    const headers = {"content-type":"application/octet-stream","content-length":"0"};
    const result = await read(vi.fn(async()=>new Response(null,{headers})) as typeof fetch,empty);
    expect(result).toEqual(request);
    await expect(read(vi.fn(async()=>new Response(Uint8Array.of(1),{headers})) as typeof fetch,empty)).rejects.toThrow();
  });
  it("rejects errors, incorrect headers, short/long streams and checksum mismatch",async()=>{
    for (const response of [new Response("denied",{status:409}),raw(bytes,1),raw(bytes.subarray(0,5)),raw(Buffer.alloc(bytes.length+1)),raw(Buffer.alloc(bytes.length,18))])
      await expect(read(vi.fn(async()=>response) as typeof fetch)).rejects.toThrow();
  });
});


describe("Development migration authority transport",()=>{
 const input={action:"resolve" as const,projectId:"build-1",sourceVersion:8,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64),ticket:"opaque."+"b".repeat(64)};
 it("uses the same service secret, bounded JSON and no redirect or caching",async()=>{
  const network=vi.fn(async()=>Response.json({ok:true}));
  await expect(requestStandaloneDevelopmentMigrationAuthority(actor,input,{endpoint,secret,fetchImpl:network as typeof fetch})).resolves.toEqual({ok:true});
  const [url,init]=network.mock.calls[0] as unknown as [string,RequestInit];expect(url).toBe(endpoint);expect(init).toMatchObject({cache:"no-store",redirect:"error",method:"POST"});expect(JSON.parse(String(init.body))).toEqual({databaseDevelopmentMigration:{...input,actorKey:actor}});expect((init.headers as Record<string,string>)["x-zoebuild-preview-authority"]).toBe(secret);
 });
 it("does not retry a rejected or ambiguous callback",async()=>{const network=vi.fn(async()=>{throw Error("lost response");});await expect(requestStandaloneDevelopmentMigrationAuthority(actor,input,{endpoint,secret,fetchImpl:network as typeof fetch})).rejects.toThrow("APP_DATABASE_DEVELOPMENT_MIGRATION_AUTHORITY_DENIED");expect(network).toHaveBeenCalledOnce();});
});


describe("Database runtime authority revocation versus unavailability",()=>{
  const input={action:"authorize" as const,projectId:"build-1",sourceVersion:8,bindingFingerprint:"a".repeat(64)};
  const call=(response:Response)=>requestStandaloneDatabaseRuntimeAuthority(actor,input,{endpoint,secret,fetchImpl:async()=>response});
  it("accepts only the explicit authenticated denial envelope as revocation",async()=>{
    await expect(call(Response.json({ok:false,code:"APP_DATABASE_RUNTIME_AUTHORITY_DENIED"},{status:409}))).rejects.toBeInstanceOf(DatabaseRuntimeAuthorizationDenied);
    for(const status of [401,403,409,429,500,503])
      await expect(call(Response.json({ok:false},{status}))).rejects.toThrow("APP_DATABASE_RUNTIME_AUTHORITY_UNAVAILABLE");
    await expect(call(Response.json({ok:false,code:"APP_DATABASE_RUNTIME_AUTHORITY_DENIED",extra:true},{status:409}))).rejects.toThrow("APP_DATABASE_RUNTIME_AUTHORITY_UNAVAILABLE");
    await expect(call(new Response("not json",{status:409}))).rejects.toThrow("APP_DATABASE_RUNTIME_AUTHORITY_UNAVAILABLE");
    await expect(call(Response.json({ok:true}))).resolves.toEqual({ok:true});
  });
});

describe("Candidate commerce uses the shared private authority transport",()=>{
 const scope={actorKey:actor,projectId:"build-1",sourceVersion:8,verificationId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
 const frame={kind:"commerce-read" as const,bodyBase64:Buffer.from('{"method":"products.list","input":{}}').toString("base64")};
 const reply={status:200,contentType:"application/json",bodyBase64:Buffer.from('{"ok":true,"result":[]}').toString("base64")};
 it("uses the same endpoint, credentials and no redirects",async()=>{
  const fetchImpl=vi.fn(async()=>Response.json(reply));
  await expect(requestCandidateCommerceAuthority(scope,frame,{endpoint,secret,fetchImpl})).resolves.toEqual(reply);
  const [url,init]=fetchImpl.mock.calls[0] as unknown as [string,RequestInit];
  expect(url).toBe(endpoint);expect(init).toMatchObject({method:"POST",cache:"no-store",redirect:"error"});
  expect(JSON.parse(String(init.body))).toEqual({candidateCommerce:{scope,frame}});
  expect((init.headers as Record<string,string>)["x-zoebuild-preview-authority"]).toBe(secret);
 });
 it("denies errors, incorrect MIME and oversized responses without retry",async()=>{
  for(const response of [Response.json(reply,{status:409}),new Response(JSON.stringify(reply)),new Response("x".repeat(4*1024*1024+1025),{headers:{"content-type":"application/json"}})]){
   const fetchImpl=vi.fn(async()=>response);
   await expect(requestCandidateCommerceAuthority(scope,frame,{endpoint,secret,fetchImpl})).rejects.toThrow("unavailable");
   expect(fetchImpl).toHaveBeenCalledOnce();
  }
 });
});


describe("Verification migration completion transport",()=>{
 const scope={projectId:"build-1",sourceVersion:8,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
 it("gives exact migration completion a bounded longer deadline without relaxing authorization polls",async()=>{
  const timeout=vi.spyOn(AbortSignal,"timeout");
  const network=vi.fn(async()=>Response.json({ok:true}));
  const options={endpoint,secret,fetchImpl:network as typeof fetch};
  try{
   await expect(requestStandaloneDatabaseVerificationAuthority(actor,{...scope,action:"complete"},options)).resolves.toEqual({ok:true});
   expect(timeout).toHaveBeenLastCalledWith(120_000);
   await requestStandaloneDatabaseVerificationAuthority(actor,{...scope,action:"authorize",bindingFingerprint:"b".repeat(64)},options);
   expect(timeout).toHaveBeenLastCalledWith(1500);
   await requestStandaloneDatabaseVerificationAuthority(actor,{...scope,action:"resolve"},options);
   expect(timeout).toHaveBeenLastCalledWith(10_000);
   expect(network).toHaveBeenCalledTimes(3);
  }finally{timeout.mockRestore();}
 });
 it("never repeats a lost or denied completion request",async()=>{
  for(const fetchImpl of [vi.fn(async()=>{throw Error("private failure");}),vi.fn(async()=>Response.json({ok:false},{status:409}))]){
   await expect(requestStandaloneDatabaseVerificationAuthority(actor,{...scope,action:"complete"},{endpoint,secret,fetchImpl:fetchImpl as typeof fetch})).rejects.toThrow("APP_DATABASE_VERIFICATION_AUTHORITY_DENIED");
   expect(fetchImpl).toHaveBeenCalledOnce();
  }
 });
});

describe("Verification runtime resolution transport",()=>{
 const scope={projectId:"build-1",sourceVersion:8,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
 const runtime={...scope,action:"runtime-resolve" as const,browserSha256:"b".repeat(64)};
 it("allows bounded claim resolution without widening lease polls or debug resolution",async()=>{
  const timeout=vi.spyOn(AbortSignal,"timeout"),log=vi.spyOn(console,"info").mockImplementation(()=>{});
  const fetchImpl=vi.fn(async()=>Response.json({ok:true}));
  const options={endpoint,secret,fetchImpl:fetchImpl as typeof fetch};
  try{
   await expect(requestStandaloneDatabaseVerificationAuthority(actor,runtime,options)).resolves.toEqual({ok:true});
   expect(timeout).toHaveBeenLastCalledWith(45_000);
   expect(log).toHaveBeenCalledWith("[ZOE-DB-RUNTIME-RESOLVE]",{outcome:"response-received",elapsedMs:expect.any(Number)});
   await requestStandaloneDatabaseVerificationAuthority(actor,{...scope,action:"runtime-authorize",bindingFingerprint:"b".repeat(64)},options);
   expect(timeout).toHaveBeenLastCalledWith(1500);
   await requestStandaloneDatabaseVerificationAuthority(actor,{...runtime,action:"runtime-debug-resolve"},options);
   expect(timeout).toHaveBeenLastCalledWith(10_000);
   expect(fetchImpl).toHaveBeenCalledTimes(3);
  }finally{timeout.mockRestore();log.mockRestore();}
 });
 it("extends only the publication runtime poll transport and never changes the wire request",async()=>{
  const timeout=vi.spyOn(AbortSignal,"timeout");
  const fetchImpl=vi.fn(async(_url:unknown,_init:RequestInit)=>Response.json({ok:true}));
  const options={endpoint,secret,fetchImpl:fetchImpl as typeof fetch,publicationRuntime:true as const};
  try{
   const request={...scope,action:"runtime-authorize" as const,bindingFingerprint:"b".repeat(64)};
   await requestStandaloneDatabaseVerificationAuthority(actor,request,options);
   expect(timeout).toHaveBeenLastCalledWith(8000);
   expect(JSON.parse(String(fetchImpl.mock.calls[0]![1].body))).toEqual({databaseVerification:{...request,actorKey:actor}});
   await requestStandaloneDatabaseVerificationAuthority(actor,request,{endpoint,secret,fetchImpl:fetchImpl as typeof fetch});
   expect(timeout).toHaveBeenLastCalledWith(1500);
   await requestStandaloneDatabaseVerificationAuthority(actor,{...request,action:"authorize"},options);
   expect(timeout).toHaveBeenLastCalledWith(1500);
  }finally{timeout.mockRestore();}
 });
 it("fails closed on timeout without repeating a possibly committed claim or logging private data",async()=>{
  const controller=new AbortController();
  const timeout=vi.spyOn(AbortSignal,"timeout").mockReturnValue(controller.signal);
  const log=vi.spyOn(console,"info").mockImplementation(()=>{});
  const fetchImpl=vi.fn(async()=>{controller.abort();throw Error("private failure");});
  try{
   await expect(requestStandaloneDatabaseVerificationAuthority(actor,runtime,{endpoint,secret,fetchImpl:fetchImpl as typeof fetch})).rejects.toThrow("APP_DATABASE_VERIFICATION_AUTHORITY_DENIED");
   expect(fetchImpl).toHaveBeenCalledOnce();
   expect(log).toHaveBeenCalledExactlyOnceWith("[ZOE-DB-RUNTIME-RESOLVE]",{outcome:"timeout",elapsedMs:expect.any(Number)});
  }finally{timeout.mockRestore();log.mockRestore();}
 });
});

it("classifies only trusted publication deadline aborts, not denials, as automatic retry candidates",async()=>{
 const scope={projectId:"build-1",sourceVersion:8,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
 const input={...scope,action:"runtime-authorize" as const,bindingFingerprint:"b".repeat(64)};
 const controller=new AbortController(),timeout=vi.spyOn(AbortSignal,"timeout").mockReturnValue(controller.signal);
 const network=vi.fn(async()=>{controller.abort();throw Error("deadline");});
 try{
  await expect(requestStandaloneDatabaseVerificationAuthority(actor,input,{endpoint,secret,fetchImpl:network as typeof fetch,publicationRuntime:true})).rejects.toBeInstanceOf(PublicationRuntimeAuthorityTimeout);
  expect(network).toHaveBeenCalledOnce();
 }finally{timeout.mockRestore();}
 await expect(requestStandaloneDatabaseVerificationAuthority(actor,input,{endpoint,secret,fetchImpl:async()=>Response.json({ok:false},{status:409}),publicationRuntime:true})).rejects.not.toBeInstanceOf(PublicationRuntimeAuthorityTimeout);
});

it("requires storage acknowledgement from the new private authority before startup writes",async()=>{
  const sample={bytes:0,pendingBytes:1024,observedAt:Date.now()};
  const send=(status:number,body:unknown)=>reportPreviewStorage(actor,request,sample,true,
    {endpoint,secret,fetchImpl:async()=>Response.json(body,{status})});
  await expect(send(400,{ok:false})).rejects.toThrow();
  await expect(send(409,{ok:false,code:"PREVIEW_STORAGE_CAPACITY_REQUIRED"}))
    .rejects.toMatchObject({code:"PREVIEW_STORAGE_CAPACITY_REQUIRED"});
  for(const body of [{ok:false},{ok:true,previewStorageObservedAt:sample.observedAt},
      {ok:false,code:"PRIVATE_ERROR",message:"secret"}]){
    await expect(send(409,body)).rejects.toMatchObject({message:"PREVIEW_STORAGE_ADMISSION_UNCONFIRMED"});
  }
  await expect(send(200,{ok:true})).rejects.toThrow("ADMISSION_UNCONFIRMED");
  await expect(send(200,{ok:true,previewStorageObservedAt:sample.observedAt-1})).rejects.toThrow();
  await expect(send(200,{ok:true,previewStorageObservedAt:sample.observedAt})).resolves.toBeUndefined();
});

it("rejects an old authority before the coordinator opens preview admission",async()=>{
 const probe=(body:unknown)=>verifyPreviewStorageAuthority({endpoint,secret,fetchImpl:async(url,init)=>{
   expect(url).toBe(endpoint);
   expect(JSON.parse(String(init?.body))).toEqual({previewStorage:{probe:"v1"}});
   return Response.json(body);
 }});
 await expect(probe({ok:true})).rejects.toThrow("INCOMPATIBLE");
 await expect(probe({ok:true,previewStorage:"v1"})).resolves.toBeUndefined();
});
