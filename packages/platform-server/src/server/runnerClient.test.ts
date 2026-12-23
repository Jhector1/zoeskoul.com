import { BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES } from "@zoeskoul/build-executor-contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunnerHttpError,runnerPost, readRunnerReadinessSnapshot, readBoundedAdminResponse } from "./runnerClient";

const requestId = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.stubEnv("RUNNER_BASE_URL", "https://runner.example.test");
  vi.stubEnv("RUNNER_SHARED_SECRET", "s".repeat(40));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ok:true}), {
    status:200,headers:{"content-type":"application/json"},
  })));
});
afterEach(() => {vi.unstubAllEnvs();vi.unstubAllGlobals();vi.restoreAllMocks();});

describe("Runner request correlation", () => {
  it("forwards only a validated request id", async () => {
    await expect(runnerPost("/diagnostic", "actor", {}, {requestId}))
      .resolves.toEqual({ok:true});
    const init = vi.mocked(fetch).mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("x-request-id")).toBe(requestId);
  });

  it("rejects malformed correlation before transport", async () => {
    await expect(runnerPost("/diagnostic", "actor", {}, {requestId:"private-url"}))
      .rejects.toThrow("Invalid Runner request correlation.");
    expect(fetch).not.toHaveBeenCalled();
  });
});


describe("private Worker raw body transport",()=>{
  it("keeps existing service headers and sends a raw frame without JSON serialization",async()=>{
    const frame=Uint8Array.of(0,0,0,1,42).buffer;
    await runnerPost("/build/jobs/production-build","u:"+"a".repeat(64),{operation:"production-build"},{detachedWorkerBody:frame});
    const init=vi.mocked(fetch).mock.calls[0]?.[1];const headers=new Headers(init?.headers);
    expect(init?.body).toBe(frame);expect(init?.redirect).toBe("error");
    expect(headers.get("content-type")).toBe("application/vnd.zoebuild.worker-source-v1");
    expect(headers.get("x-runner-secret")).toBe("s".repeat(40));expect(headers.get("x-actor-key")).toBe("u:"+"a".repeat(64));
  });
  it("rejects raw transport to any other route and oversized bodies",async()=>{
    await expect(runnerPost("/sessions/start","actor",{},{detachedWorkerBody:new ArrayBuffer(5)})).rejects.toThrow();
    await expect(runnerPost("/build/jobs/production-build","actor",{},{detachedWorkerBody:new ArrayBuffer(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES+1)})).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("admits the exact canonical frame boundary without changing the bytes",async()=>{
    const frame=new ArrayBuffer(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES);
    await expect(runnerPost("/build/jobs/production-build","actor",{},{detachedWorkerBody:frame})).resolves.toEqual({ok:true});
    expect(fetch).toHaveBeenCalledOnce();expect(vi.mocked(fetch).mock.calls[0]?.[1]?.body).toBe(frame);
  });
});

describe("bounded Admin readiness observation",()=>{
  it("reads only the measured authenticated Runner deployment snapshot",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>Response.json({ok:true,observedAt:123,zoebuildDeployment:{admissionOpen:true},unrelated:"private"})));
    await expect(readRunnerReadinessSnapshot()).resolves.toEqual({observedAt:123,deployment:{admissionOpen:true}});
    const [url,init]=vi.mocked(fetch).mock.calls[0]!;
    expect(String(url)).toBe("https://runner.example.test/health");expect(init?.redirect).toBe("error");expect(init?.signal).toBeDefined();expect(new Headers(init?.headers).get("x-runner-secret")).toBe("s".repeat(40));
  });
  it("returns unavailable for invalid or unsuccessful readiness responses",async()=>{
    for(const response of [Response.json(null),Response.json([]),new Response("not JSON",{headers:{"content-type":"application/json"}}),Response.json({}, {status:503}),Response.json({ok:true,observedAt:123,zoebuildDeployment:[]})]){
      vi.stubGlobal("fetch",vi.fn(async()=>response));
      await expect(readRunnerReadinessSnapshot()).resolves.toBeNull();
    }
  });
  it("rejects oversized, non-JSON and unsuccessful responses",async()=>{
    await expect(readBoundedAdminResponse(Response.json({oversized:"x".repeat(65536)}))).resolves.toBeNull();
    await expect(readBoundedAdminResponse(new Response("not JSON"))).resolves.toBeNull();
    await expect(readBoundedAdminResponse(Response.json({}, {status:503}))).resolves.toBeNull();
  });
});

it("correlates production transport failure with a closed code and never logs raw exception details",async()=>{
  const log=vi.spyOn(console,"info").mockImplementation(()=>{});
  vi.stubGlobal("fetch",vi.fn(async()=>{throw Object.assign(new Error("private-url"),{cause:{code:"UND_ERR_HEADERS_TIMEOUT",message:"private-secret"}});}));
  await expect(runnerPost("/build/jobs/production-build","actor",{},{requestId})).rejects.toThrow("Runner fetch failed for /build/jobs/production-build");
  expect(log.mock.calls).toContainEqual(["[ZOE-RUNNER-BUILD-TRANSPORT]",expect.objectContaining({requestId,stage:"fetch-failed",code:"UND_ERR_HEADERS_TIMEOUT"})]);
  expect(JSON.stringify(log.mock.calls)).not.toContain("private-secret");
  expect(JSON.stringify(log.mock.calls)).not.toContain("private-url");
});

it("preserves only an exact sanitized verification diagnostic on Runner failures",async()=>{
  const verificationDiagnostic={format:1,requestId,verificationId:requestId,workerExecutionId:"22222222-2222-4222-8222-222222222222",candidateSha256:"a".repeat(64),stage:"workspace-cleanup",code:"RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED",classification:"recoverable-infrastructure",retryable:true,elapsedMs:147467,dependencyPreparation:"completed",cleanup:"interrupted"};
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({ok:false,code:"RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED",error:"Trusted production build failed.",verificationDiagnostic},{status:500})));
  const error=await runnerPost("/build/jobs/production-build","actor",{operation:"production-build"},{requestId}).catch(value=>value);
  expect(error).toBeInstanceOf(RunnerHttpError);
  if (!(error instanceof RunnerHttpError)) throw new Error("Expected RunnerHttpError for error response");
  expect(error.verificationDiagnostic).toEqual(verificationDiagnostic);
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({ok:false,verificationDiagnostic:{...verificationDiagnostic,privateSource:"secret"}},{status:500})));
  const sanitized=await runnerPost("/build/jobs/production-build","actor",{},{requestId}).catch(value=>value);
  if (!(sanitized instanceof RunnerHttpError)) throw new Error("Expected RunnerHttpError for sanitized response");
  expect(sanitized.verificationDiagnostic).toEqual(verificationDiagnostic);
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({ok:false,verificationDiagnostic:{...verificationDiagnostic,requestId:"33333333-3333-4333-8333-333333333333",privateSource:"secret"}},{status:500})));
  const rejected=await runnerPost("/build/jobs/production-build","actor",{operation:"production-build"},{requestId}).catch(value=>value);
  if (!(rejected instanceof RunnerHttpError)) throw new Error("Expected RunnerHttpError for rejected response");
  expect(rejected.verificationDiagnostic).toBeUndefined();
});

it("admits detached transport only on the explicit scoped migration route and refuses redirects",async()=>{const frame=new ArrayBuffer(5);await runnerPost("/build/jobs/verification-migration","u:"+"a".repeat(64),{},{requestId,detachedWorkerBody:frame});const first=vi.mocked(fetch).mock.calls[0]?.[1];expect(first?.body).toBe(frame);expect(first?.redirect).toBe("error");expect(new Headers(first?.headers).get("x-request-id")).toBe(requestId);await runnerPost("/build/jobs/verification-migration","actor",{},{requestId});expect(vi.mocked(fetch).mock.calls[1]?.[1]?.redirect).toBe("error");});

it("uses the same authenticated framed transport on the exact runtime route and refuses redirects",async()=>{const frame=new ArrayBuffer(5);await runnerPost("/build/jobs/verification-runtime","actor",{},{requestId,detachedWorkerBody:frame});expect(vi.mocked(fetch).mock.calls[0]?.[1]?.body).toBe(frame);expect(vi.mocked(fetch).mock.calls[0]?.[1]?.redirect).toBe("error");await runnerPost("/build/jobs/verification-runtime","actor",{},{requestId});expect(vi.mocked(fetch).mock.calls[1]?.[1]?.redirect).toBe("error");vi.stubGlobal("fetch",vi.fn(async()=>{throw Error("secret")}));await expect(runnerPost("/build/jobs/verification-runtime","actor",{},{requestId})).rejects.toThrow("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");});

it("reconciles a lost successful production build body as transport uncertainty",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>new Response("{",{status:200})));
  await expect(runnerPost("/build/jobs/production-build","actor",{},{requestId})).rejects.toThrow("Runner fetch failed for /build/jobs/production-build");
});


it("reconciles undecodable production gateway failures without replaying the POST",async()=>{
  const log=vi.spyOn(console,"info").mockImplementation(()=>{});
  for(const status of [502,503,504]){
    const dispatch=vi.fn(async()=>new Response("<html>private upstream detail</html>",{status}));
    vi.stubGlobal("fetch",dispatch);
    await expect(runnerPost("/build/jobs/production-build","actor",{},{requestId})).rejects.toThrow("Runner fetch failed for /build/jobs/production-build");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toContainEqual(["[ZOE-RUNNER-BUILD-TRANSPORT]",expect.objectContaining({requestId,stage:"body-failed",status})]);
  }
  expect(JSON.stringify(log.mock.calls)).not.toContain("private upstream detail");
});

it("preserves structured production gateway errors and permanent HTTP refusals",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({code:"BUILD_DEPENDENCY_INSTALL_FAILED",error:"Trusted build failed."},{status:502})));
  const structured=await runnerPost("/build/jobs/production-build","actor",{},{requestId}).catch(value=>value);
  expect(structured).toBeInstanceOf(RunnerHttpError);
  expect(structured).toMatchObject({status:502,code:"BUILD_DEPENDENCY_INSTALL_FAILED"});
  vi.stubGlobal("fetch",vi.fn(async()=>new Response("Forbidden",{status:403})));
  const refused=await runnerPost("/build/jobs/production-build","actor",{},{requestId}).catch(value=>value);
  expect(refused).toBeInstanceOf(RunnerHttpError);
  expect(refused).toMatchObject({status:403});
  vi.stubGlobal("fetch",vi.fn(async()=>new Response("Bad Gateway",{status:502})));
  const other=await runnerPost("/diagnostic","actor",{},{requestId}).catch(value=>value);
  expect(other).toBeInstanceOf(RunnerHttpError);
  expect(other).toMatchObject({status:502});
});
