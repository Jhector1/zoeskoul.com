import { afterEach, describe, expect, it, vi } from "vitest";
import { observeReleaseFlags } from "@zoeskoul/build-executor-contracts";
import { GET } from "./route";
const runner = vi.hoisted(()=>vi.fn());
vi.mock("@/lib/build/releaseFlagBuildReceipt",()=>({readReleaseFlagBuildReceipt:async()=>null}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({readRunnerFeatureFlagSnapshot:runner}));
const secret="a".repeat(64);
const request=(value?:string)=>new Request("http://localhost:3004/api/internal/admin/feature-flags", {headers:value?{"x-zoebuild-admin-monitor-secret":value}:{}});
afterEach(()=>{vi.unstubAllEnvs();runner.mockReset();});
describe("private Admin flag monitor",()=>{
  it("denies missing, invalid and incorrect service credentials before Runner access",async()=>{
    vi.stubEnv("ZOEBUILD_ADMIN_MONITOR_SECRET",secret);
    for(const input of [undefined,"short","b".repeat(64)]) expect((await GET(request(input))).status).toBe(403);
    expect(runner).not.toHaveBeenCalled();
  });
  it("reports runtime flags without returning any secret or identifier",async()=>{
    vi.stubEnv("ZOEBUILD_ADMIN_MONITOR_SECRET",secret);vi.stubEnv("ZOEBUILD_MANAGED_R2_READS","1");
    vi.stubEnv("ZOEBUILD_MEDIA_PILOT_OWNER_ID","private-owner-fixture");
    runner.mockResolvedValue(observeReleaseFlags("runner",{},"production"));
    const response=await GET(request(secret));expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toContain("no-store");
    const text=await response.text();expect(text).not.toContain(secret);expect(text).not.toContain("private-owner-fixture");
    expect(JSON.parse(text).zoebuild.flags.find((row:{name:string})=>row.name==="ZOEBUILD_MANAGED_R2_READS")).toMatchObject({gate:"enabled"});
  });
  it("does not turn a Runner transport failure into a disabled flag observation",async()=>{
    vi.stubEnv("ZOEBUILD_ADMIN_MONITOR_SECRET",secret);runner.mockRejectedValue(new Error("secret transport fixture"));
    const data=await (await GET(request(secret))).json();expect(data.runner).toBeNull();expect(JSON.stringify(data)).not.toContain("secret transport fixture");
  });
});
