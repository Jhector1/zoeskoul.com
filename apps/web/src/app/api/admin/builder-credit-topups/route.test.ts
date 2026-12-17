import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({admin:vi.fn(),auth:vi.fn(),query:vi.fn(),read:vi.fn(),publish:vi.fn(),discover:vi.fn()}));
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:m.admin}));
vi.mock("@/lib/auth",()=>({auth:m.auth}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:m.query}}));
vi.mock("@/lib/billing/zoeBuildAiCreditCatalog.server",()=>({readCreditCatalogRevision:m.read,publishCreditCatalog:m.publish,liveCreditProviderConfigured:()=>true,discoverLiveCreditPrices:m.discover}));
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";
import {GET,POST} from "./route";
const configuration={schemaVersion:1,conversionVersionId:target.conversion.versionId,packs:[]};
const body={expectedRevisionId:null,configuration};
const req=(payload:unknown=body,method="POST",origin="http://localhost:3001")=>new Request("http://localhost:3000/api/admin/builder-credit-topups",{method,headers:{Origin:origin,"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify(payload)}:{})});
describe("live credit catalog publication identity",()=>{
 beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID","7710090622432636966");m.admin.mockResolvedValue(null);m.auth.mockResolvedValue({user:{id:"actual-admin"}});m.query.mockResolvedValue([{ok:true}]);m.read.mockResolvedValue(null);m.publish.mockResolvedValue({id:"r1",configuration});});
 afterEach(()=>vi.unstubAllEnvs());
 it("shows verified publication readiness and refuses unknown database identity",async()=>{expect(await (await GET(req(null,"GET"))).json()).toMatchObject({publicationAllowed:true});m.query.mockResolvedValue([{ok:false}]);expect(await (await GET(req(null,"GET"))).json()).toMatchObject({publicationAllowed:false});expect((await POST(req())).status).toBe(403);expect(m.publish).not.toHaveBeenCalled();});
 it("denies missing identity before Stripe or catalog publication",async()=>{vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID",undefined);expect((await POST(req())).status).toBe(403);expect(m.query).not.toHaveBeenCalled();expect(m.publish).not.toHaveBeenCalled();});
 it("preserves Admin and origin authorization",async()=>{expect((await POST(req(body,"POST","https://untrusted.invalid"))).status).toBe(403);m.admin.mockResolvedValue(new Response(null,{status:403}));expect((await POST(req())).status).toBe(403);expect(m.publish).not.toHaveBeenCalled();});
 it("publishes only after proof and uses authenticated actor",async()=>{expect((await POST(req())).status).toBe(200);expect(m.publish).toHaveBeenCalledWith({expectedRevisionId:null,actorId:"actual-admin",configuration});});
 it("redacts unavailable identity and preserves stale catalog rejection",async()=>{m.query.mockRejectedValueOnce(Error("private-db-error"));const denied=await POST(req());expect(denied.status).toBe(503);expect(await denied.text()).not.toContain("private-db-error");expect(m.publish).not.toHaveBeenCalled();m.publish.mockRejectedValueOnce(Error("BUILDER_CAPABILITY_REVISION_CONFLICT"));expect((await POST(req())).status).toBe(409);});
});

describe("Admin-only Stripe price discovery",()=>{
 const request=(origin="http://localhost:3001")=>new Request("http://localhost:3000/api/admin/builder-credit-topups?view=prices",{headers:{Origin:origin}});
 beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID","7710090622432636966");m.admin.mockResolvedValue(null);m.query.mockResolvedValue([{ok:true}]);m.discover.mockResolvedValue([{priceId:"price_verified",amountUsdMinor:500}]);});
 afterEach(()=>vi.unstubAllEnvs());
 it("returns only reviewed options with no-store and no publication",async()=>{const response=await GET(request());expect(response.headers.get("Cache-Control")).toBe("no-store");expect(await response.json()).toEqual({prices:[{priceId:"price_verified",amountUsdMinor:500}]});expect(m.publish).not.toHaveBeenCalled();});
 it("refuses untrusted origins, non-admin and unknown database before provider access",async()=>{expect((await GET(request("https://untrusted.invalid"))).status).toBe(403);m.admin.mockResolvedValueOnce(new Response(null,{status:403}));expect((await GET(request())).status).toBe(403);m.query.mockResolvedValueOnce([{ok:false}]);expect((await GET(request())).status).toBe(403);expect(m.discover).not.toHaveBeenCalled();});
 it("redacts provider failures",async()=>{m.discover.mockRejectedValueOnce(Error("private-provider-detail"));const response=await GET(request());expect(response.status).toBe(503);expect(await response.text()).not.toContain("private-provider-detail");});
});
