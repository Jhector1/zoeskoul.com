import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({admin:vi.fn(),auth:vi.fn(),query:vi.fn(),read:vi.fn(),history:vi.fn(),publish:vi.fn()}));
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:m.admin}));
vi.mock("@/lib/auth",()=>({auth:m.auth}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:m.query}}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy",async original=>({...(await original<typeof import("@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy")>()),readBuilderCommercialRevision:m.read,listBuilderCommercialHistory:m.history,publishBuilderCommercialRevision:m.publish}));
import {GET,POST} from "../../../../../../../payment/canonical/web/admin/builder-plans/commercial";
const configuration={schemaVersion:1,freeMonthlyCredits:"30",paidOffers:{basic:{monthlyCredits:"300",nativeStorageBytes:"10737418240",unitAmountMinor:1500},intermediate:{monthlyCredits:"1000",nativeStorageBytes:"26843545600",unitAmountMinor:3500},advanced:{monthlyCredits:"3000",nativeStorageBytes:"107374182400",unitAmountMinor:7900}}};
const body={expectedRevisionId:"r1",configuration};
function req(payload:unknown=body,origin:string|null="http://localhost:3001",method="POST",contentType="application/json"){
 return new Request("http://localhost:3000/api/admin/builder-plans/commercial",{method,headers:{...(origin===null?{}:{Origin:origin}),"Content-Type":contentType},...(method==="POST"?{body:JSON.stringify(payload)}:{})});
}
describe("Admin commercial policy",()=>{
 beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID","7710090622432636966");m.admin.mockResolvedValue(null);m.auth.mockResolvedValue({user:{id:"actual-admin"}});m.query.mockResolvedValue([{ok:true}]);m.read.mockResolvedValue({id:"r1",configuration});m.history.mockResolvedValue([]);m.publish.mockResolvedValue({id:"r2",configuration});});
 afterEach(()=>vi.unstubAllEnvs());
 it("returns the current policy, history and verified publication status without caching",async()=>{const res=await GET(req(null,undefined,"GET"));expect(res.status).toBe(200);expect(res.headers.get("Cache-Control")).toContain("no-store");expect(await res.json()).toMatchObject({active:{id:"r1",configuration},history:[],publicationAllowed:true});});
 it("requires Admin, explicit allowed origin and JSON",async()=>{expect((await POST(req(body,null))).status).toBe(403);expect((await POST(req(body,"https://untrusted.invalid"))).status).toBe(403);expect((await POST(req(body,undefined,"POST","text/plain"))).status).toBe(415);m.admin.mockResolvedValue(new Response(null,{status:403}));expect((await GET(req(null,undefined,"GET"))).status).toBe(403);expect((await POST(req())).status).toBe(403);expect(m.publish).not.toHaveBeenCalled();});
 it("rejects caller actor identity, invalid allowances and oversized bodies",async()=>{expect((await POST(req({...body,actorId:"forged"}))).status).toBe(400);expect((await POST(req({...body,configuration:{...configuration,freeMonthlyCredits:"0"}}))).status).toBe(400);expect((await POST(req({...body,expectedRevisionId:"x".repeat(20000)}))).status).toBe(400);expect(m.publish).not.toHaveBeenCalled();});
 it("requires real Admin actor and exact live database proof",async()=>{m.auth.mockResolvedValueOnce({user:{}});expect((await POST(req())).status).toBe(403);m.query.mockResolvedValueOnce([{ok:false}]);expect((await POST(req())).status).toBe(403);vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID",undefined);expect((await POST(req())).status).toBe(403);expect(m.publish).not.toHaveBeenCalled();});
 it("publishes the existing policy family with CAS and authenticated actor",async()=>{expect((await POST(req())).status).toBe(200);expect(m.publish).toHaveBeenCalledWith(expect.objectContaining({actorId:"actual-admin",expectedRevisionId:"r1",configuration}));});
 it("reports conflict and redacts internal errors",async()=>{m.publish.mockRejectedValueOnce(Error("BUILDER_CAPABILITY_REVISION_CONFLICT"));expect((await POST(req())).status).toBe(409);m.publish.mockRejectedValueOnce(Error("internal-secret"));const res=await POST(req());expect(res.status).toBe(503);expect(await res.text()).not.toContain("internal-secret");});
});
