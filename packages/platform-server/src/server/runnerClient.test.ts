import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runnerPost, readRunnerFeatureFlagSnapshot, readBoundedAdminFlagResponse } from "./runnerClient";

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
    await expect(runnerPost("/build/jobs/production-build","actor",{},{detachedWorkerBody:new ArrayBuffer(8*1024*1024+1)})).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("bounded Admin flag observation",()=>{
  it("reads only the existing authenticated Runner health snapshot",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>Response.json({ok:true,zoebuildFlags:{service:"runner"},unrelated:"private"})));
    await expect(readRunnerFeatureFlagSnapshot()).resolves.toEqual({service:"runner"});
    const [url,init]=vi.mocked(fetch).mock.calls[0]!;
    expect(String(url)).toBe("https://runner.example.test/health");expect(init?.redirect).toBe("error");expect(init?.signal).toBeDefined();expect(new Headers(init?.headers).get("x-runner-secret")).toBe("s".repeat(40));
  });
  it("rejects oversized, non-JSON and unsuccessful responses",async()=>{
    await expect(readBoundedAdminFlagResponse(Response.json({oversized:"x".repeat(65536)}))).resolves.toBeNull();
    await expect(readBoundedAdminFlagResponse(new Response("not JSON"))).resolves.toBeNull();
    await expect(readBoundedAdminFlagResponse(Response.json({}, {status:503}))).resolves.toBeNull();
  });
});
