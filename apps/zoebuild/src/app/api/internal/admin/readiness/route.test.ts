import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({registry:vi.fn(),gate:vi.fn(),runner:vi.fn(),policy:vi.fn(),db:vi.fn()}));
vi.mock("@/lib/build/productionAiBillingRegistry",()=>({readProductionAiBillingRegistry:m.registry}));
vi.mock("@/lib/build/zoeProductionBillingGate",()=>({assertZoeProductionBillingReady:m.gate}));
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
 it("returns only safe expiry information and does not query the DB or Runner",async()=>{const at="2026-12-18T18:00:00.000Z";m.registry.mockReturnValue({profiles:[{evidence:{verifiedAt:at}}],priceReviews:[{observedAt:at}],operationalReviews:[{reviewedAt:at,evidenceRefs:{secret:"private"}}]});const response=await GET(request());expect(await response.json()).toEqual({schema:"zoebuild.billing-readiness.v1",state:"ready",observedAt:Date.now(),expiresAt:"2026-12-25T18:00:00.000Z"});expect(response.headers.get("Cache-Control")).toBe("private, no-store");expect(m.db).not.toHaveBeenCalled();expect(m.runner).not.toHaveBeenCalled();});
 it("does not expose diagnostics or mark a failed gate ready",async()=>{m.registry.mockImplementation(()=>{throw Error("private secret")});expect(await (await GET(request())).json()).toMatchObject({state:"unavailable",expiresAt:null});m.registry.mockReturnValue({profiles:[{evidence:{verifiedAt:"2026-12-12T18:00:00.000Z"}}],priceReviews:[{observedAt:"2026-12-12T18:00:00.000Z"}],operationalReviews:[{reviewedAt:"2026-12-12T18:00:00.000Z"}]});m.gate.mockImplementation(()=>{throw Error("private secret")});expect(await (await GET(request())).json()).toMatchObject({state:"expired"});});
 it("leaves the original readiness schema and behavior unchanged",async()=>{m.runner.mockResolvedValue({ok:true});m.policy.mockResolvedValue({});const body=await (await GET(request("runtime"))).json();expect(body.schema).toBe("zoebuild.runtime-readiness.v1");expect(body).not.toHaveProperty("expiresAt");expect(m.registry).not.toHaveBeenCalled();});
});
