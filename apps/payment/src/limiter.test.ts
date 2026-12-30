import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
const sdk=vi.hoisted(()=>({ limit:vi.fn(),redis:vi.fn(),fallback:vi.fn() }));
vi.mock("../../../packages/platform-server/node_modules/@upstash/redis",()=>({Redis:class { constructor(options:unknown){sdk.redis(options)} }}));
vi.mock("../../../packages/platform-server/node_modules/@upstash/ratelimit",()=>({Ratelimit:class { static slidingWindow=vi.fn();limit=sdk.limit }}));
vi.mock("@zoeskoul/platform-server/security/inMemoryRateLimit",()=>({inMemoryRateLimit:sdk.fallback}));
const url="https://test-22d.upstash.io";
const cfg={bucket:"payment-test",limit:3,window:"1 h"} as const;
const ok={success:true,limit:3,remaining:2,reset:Date.now()+60000};
beforeEach(()=>{
  vi.stubEnv("NODE_ENV","production");
  vi.stubEnv("PAYMENT_RUNTIME","canonical");
  vi.stubEnv("PAYMENT_UPSTASH_ORIGIN_SHA256",createHash("sha256").update(url).digest("hex"));
  vi.stubEnv("UPSTASH_REDIS_REST_URL",url);
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN",randomBytes(32).toString("hex"));
});
afterEach(()=>{
  expect(sdk.fallback).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
test.each([undefined,"http://test-22d.upstash.io","https://other.upstash.io",url+"/x",url+":8443",
  url+"?query",url+"#hash","https://user@test-22d.upstash.io",url+".invalid","https://127.0.0.1"])(
  "refuses missing, unapproved or non-canonical REST URL %s",async value=>{
    vi.stubEnv("UPSTASH_REDIS_REST_URL",value);
    await expect(rateLimit("fixture",cfg)).rejects.toThrow();
    expect(sdk.redis).not.toHaveBeenCalled();
  });
test("canonical limiter cannot reuse a cached client after loss of configuration",async()=>{
  sdk.limit.mockResolvedValueOnce(ok);
  expect((await rateLimit("fixture",cfg)).ok).toBe(true);
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN",undefined);
  await expect(rateLimit("fixture",cfg)).rejects.toThrow();
  expect(sdk.limit).toHaveBeenCalledOnce();
});
test.each([{reason:"timeout"},{remaining:-1},{remaining:NaN},{limit:0},{success:null},{reset:0}])(
  "denies an unverified SDK success %j", async change=>{
    sdk.limit.mockResolvedValueOnce({...ok,...change});
    await expect(rateLimit("fixture",cfg)).rejects.toThrow("PAYMENT_LIMITER_UNAVAILABLE");
  });
test("preserves a real denial and never falls back on dependency failure",async()=>{
  sdk.limit.mockResolvedValueOnce({...ok,success:false,remaining:0}).mockRejectedValueOnce(Error("offline"));
  expect((await rateLimit("fixture",cfg)).ok).toBe(false);
  await expect(rateLimit("fixture",cfg)).rejects.toThrow();
});
