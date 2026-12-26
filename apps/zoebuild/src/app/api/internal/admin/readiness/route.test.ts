import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({registry:vi.fn(),gate:vi.fn(),runner:vi.fn(),policy:vi.fn(),db:vi.fn()}));
vi.mock("@/lib/build/billingReadinessDetail",()=>({billingReadinessDetail:m.registry}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({readRunnerReadinessSnapshot:m.runner}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",()=>({readBuilderCapabilityRevision:m.policy}));
vi.mock("@zoeskoul/db",()=>({getPrismaClient:m.db}));
import {GET} from "./route";
const secret="a".repeat(64);
const request=(scope="billing",key=secret)=>new Request(`https://test.invalid/api/internal/admin/readiness?scope=${scope}`,{headers:{"x-zoebuild-admin-monitor-secret":key}});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_ADMIN_MONITOR_SECRET",secret);vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-19T18:00:00.000Z"));});
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();});
describe("private billing readiness observation",()=>{
 it("authenticates before reading any registry or readiness source",async()=>{expect((await GET(request("billing","b".repeat(64)))).status).toBe(403);expect(m.registry).not.toHaveBeenCalled();expect(m.db).not.toHaveBeenCalled();});
 it("returns only summary information and protects full billing detail",async()=>{
    const summary={state:"ready",observedAt:Date.now(),expiresAt:null};
    const detail={summary,models:[{key:"deepseek/unit"}]};
    m.registry.mockResolvedValue(detail);
    expect((await GET(request("billing-detail","b".repeat(64)))).status).toBe(403);
    expect(m.registry).not.toHaveBeenCalled();
    const response=await GET(request());
    expect(await response.json()).toEqual({schema:"zoebuild.billing-readiness.v1",...summary});
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await (await GET(request("billing-detail"))).json()).toEqual(detail);
    expect(m.db).not.toHaveBeenCalled();expect(m.runner).not.toHaveBeenCalled();
 });
 it("leaves the original readiness schema and behavior unchanged",async()=>{m.runner.mockResolvedValue({ok:true});m.policy.mockResolvedValue({});const body=await (await GET(request("runtime"))).json();expect(body.schema).toBe("zoebuild.runtime-readiness.v1");expect(body).not.toHaveProperty("expiresAt");expect(m.registry).not.toHaveBeenCalled();});
});
