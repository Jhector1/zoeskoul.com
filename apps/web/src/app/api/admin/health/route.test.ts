import { afterEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { GET } from "./route";
const {auth,monitor}=vi.hoisted(()=>({auth:vi.fn(),monitor:vi.fn()}));
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:auth}));
vi.mock("@/lib/admin/health/privateZoeBuildReadinessObservation",()=>({readPrivateZoeBuildReadinessObservation:monitor}));
afterEach(()=>{vi.unstubAllEnvs();auth.mockReset();monitor.mockReset();});
const request=(scope:string)=>new Request(`https://zoeskoul.com/api/admin/health?scope=${scope}`);
describe("production health API",()=>{
  it("authenticates before observing production services",async()=>{
    vi.stubEnv("NODE_ENV","production");auth.mockResolvedValue(NextResponse.json({error:"denied"},{status:403}));
    expect((await GET(request("zoebuild"))).status).toBe(403);expect(monitor).not.toHaveBeenCalled();
  });
  it("uses the private monitor only for ZoeBuild and reports failure honestly",async()=>{
    vi.stubEnv("NODE_ENV","production");auth.mockResolvedValue(null);monitor.mockRejectedValue(new Error("private error"));
    const response=await GET(request("zoebuild"));const report=await response.json();expect(report.environment).toBe("production");expect(report.collection).toBe("unavailable");expect(JSON.stringify(report)).not.toContain("private error");
    expect((await (await GET(request("zoelearning"))).json()).environment).toBe("unconfigured");expect(monitor).toHaveBeenCalledTimes(1);
  });
});
