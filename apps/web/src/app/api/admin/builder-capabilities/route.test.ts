import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withBuilderAvailabilityDraft,withBuilderBrandingDefaults,parseBuilderCapabilityConfiguration,BUILDER_BRANDING_CAPABILITY_KEYS,BUILDER_CAPABILITY_KEYS, BUILDER_CAPABILITY_PLANS } from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
const m=vi.hoisted(()=>({admin:vi.fn(),auth:vi.fn(),query:vi.fn(),read:vi.fn(),history:vi.fn(),publish:vi.fn()}));
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:m.admin}));
vi.mock("@/lib/auth",()=>({auth:m.auth}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:m.query}}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",async importOriginal=>({...(await importOriginal<typeof import("@zoeskoul/platform-server/billing/platformCapabilityPolicy")>()),readBuilderCapabilityRevision:m.read,listBuilderCapabilityHistory:m.history,publishBuilderCapabilityRevision:m.publish}));
import { GET, POST } from "./route";
const switches=()=>Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(k=>[k,true]));
const configuration={schemaVersion:1,global:switches(),plans:Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(p=>[p,switches()]))};
const body={expectedRevisionId:"r1",configuration};
function req(payload:unknown=body,origin:string|null="http://localhost:3001",method="POST",contentType="application/json") {
 return new Request("http://localhost:3000/api/admin/builder-capabilities",{method,headers:{...(origin===null?{}:{Origin:origin}),"Content-Type":contentType},...(method==="POST"?{body:JSON.stringify(payload)}:{})});
}
describe("Admin capability configuration",()=>{
 beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv("ZOEBUILD_BRANDING_POLICY_WRITE_ENABLED",undefined);vi.stubEnv("NODE_ENV","development");vi.stubEnv("ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED",undefined);vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID",undefined);vi.stubEnv("DATABASE_URL","postgresql://localhost:55432/learnoir_db?schema=public");
  m.admin.mockResolvedValue(null);m.auth.mockResolvedValue({user:{id:"actual-admin"}});m.query.mockResolvedValue([{db:"learnoir_db",schema:"public",addr:"127.0.0.1",port:55432,replica:false}]);
  m.read.mockResolvedValue({id:"r1",configuration});m.history.mockResolvedValue([]);m.publish.mockResolvedValue({id:"r2",configuration});
 });
 afterEach(()=>vi.unstubAllEnvs());
 it("blocks untrusted and missing origins before publication",async()=>{
  expect((await POST(req(body,"https://untrusted.invalid"))).status).toBe(403);expect((await POST(req(body,null))).status).toBe(403);expect(m.admin).not.toHaveBeenCalled();expect(m.publish).not.toHaveBeenCalled();
 });
 it("denies non-admin reads and writes",async()=>{
  m.admin.mockResolvedValue(new Response(null,{status:403}));expect((await GET(req(null,undefined,"GET"))).status).toBe(403);expect((await POST(req())).status).toBe(403);expect(m.read).not.toHaveBeenCalled();expect(m.publish).not.toHaveBeenCalled();
 });
 it("returns server vocabulary, revision and history without caching",async()=>{
  const res=await GET(req(null,undefined,"GET"));expect(res.status).toBe(200);expect(res.headers.get("Cache-Control")).toBe("private, no-store");expect(await res.json()).toMatchObject({active:{id:"r1"},features:BUILDER_CAPABILITY_KEYS,plans:BUILDER_CAPABILITY_PLANS,publicationAllowed:true});
 });
 it("refuses malformed input, non-JSON and caller-supplied actor",async()=>{
  expect((await POST(req({...body,actorId:"forged"}))).status).toBe(400);expect((await POST(req({...body,configuration:{...configuration,global:{...configuration.global,chat:"false"}}}))).status).toBe(400);expect((await POST(req(body,undefined,"POST","text/plain"))).status).toBe(415);expect(m.publish).not.toHaveBeenCalled();
 });
 it("requires authenticated operator identity",async()=>{m.auth.mockResolvedValue({user:{}});expect((await POST(req())).status).toBe(403);expect(m.publish).not.toHaveBeenCalled();});
 it("uses authenticated actor and expected revision for atomic publication",async()=>{
  expect((await POST(req())).status).toBe(200);expect(m.publish).toHaveBeenCalledWith(expect.objectContaining({actorId:"actual-admin",expectedRevisionId:"r1",configuration}));
 });
 it("refuses unpinned production, remote local DB configuration and wrong actual DB",async()=>{
  vi.stubEnv("NODE_ENV","production");expect((await POST(req())).status).toBe(403);vi.stubEnv("NODE_ENV","development");vi.stubEnv("DATABASE_URL","postgresql://remote:55432/learnoir_db");expect((await POST(req())).status).toBe(403);vi.stubEnv("DATABASE_URL","postgresql://localhost:55432/learnoir_db");m.query.mockResolvedValue([{db:"other"}]);expect((await POST(req())).status).toBe(403);expect(m.publish).not.toHaveBeenCalled();
 });
 it("publishes only against the pinned live platform database",async()=>{
  vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID","7710090622432636966");
  m.query.mockResolvedValueOnce([{ok:false}]);expect((await POST(req())).status).toBe(403);expect(m.publish).not.toHaveBeenCalled();
  m.query.mockResolvedValueOnce([{ok:true}]);expect((await POST(req())).status).toBe(200);expect(m.publish).toHaveBeenCalledTimes(1);
 });
 it("gates expanded branding writes and prevents legacy downgrade",async()=>{
  const extended=withBuilderBrandingDefaults(parseBuilderCapabilityConfiguration(configuration));
  expect((await POST(req({...body,configuration:extended}))).status).toBe(403);
  expect(m.publish).not.toHaveBeenCalled();
  vi.stubEnv("ZOEBUILD_BRANDING_POLICY_WRITE_ENABLED","1");
  const report=await (await GET(req(null,undefined,"GET"))).json();
  expect(report.features).toEqual(BUILDER_BRANDING_CAPABILITY_KEYS);
  expect(report.featureRows.at(-1)).toEqual({key:"remove_branding",label:"Remove ZoeBuild branding",availabilityControlled:false});
  expect(report.active.configuration).toEqual(extended);
  expect((await POST(req())).status).toBe(409);
  expect((await POST(req({...body,configuration:extended}))).status).toBe(200);
  vi.stubEnv("ZOEBUILD_BRANDING_POLICY_WRITE_ENABLED",undefined);
  m.read.mockResolvedValue({id:"r1",configuration:extended});
  expect((await POST(req())).status).toBe(403);
  expect((await (await GET(req(null,undefined,"GET"))).json()).publicationAllowed).toBe(false);
 });
 it("exposes a reviewable availability draft without replacing the active revision",async()=>{
  const data=await (await GET(req(null,undefined,"GET"))).json();
  expect(data.active.configuration.availability).toBeUndefined();
  expect(data.availabilityDraft.availability.custom_domain).toBe("planned");
  expect(data.featureRows.map((row:{key:string})=>row.key)).toEqual(BUILDER_CAPABILITY_KEYS);
  expect(data.availabilityPublicationAllowed).toBe(true);
 });
 it("publishes explicit availability and preserves it on older plan-only edits",async()=>{
  const draft=withBuilderAvailabilityDraft(parseBuilderCapabilityConfiguration(configuration));
  expect((await POST(req({...body,configuration:draft}))).status).toBe(200);
  expect(m.publish).toHaveBeenLastCalledWith(expect.objectContaining({configuration:draft}));
  m.read.mockResolvedValue({id:"r1",configuration:draft});
  expect((await POST(req())).status).toBe(200);
  expect(m.publish).toHaveBeenLastCalledWith(expect.objectContaining({configuration:draft}));
 });
 it("requires coordinated production reader rollout before availability changes",async()=>{
  vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID","7710090622432636966");m.query.mockResolvedValue([{ok:true}]);
  const draft=withBuilderAvailabilityDraft(parseBuilderCapabilityConfiguration(configuration));
  expect((await (await GET(req(null,undefined,"GET"))).json()).availabilityPublicationAllowed).toBe(false);
  expect((await POST(req({...body,configuration:draft}))).status).toBe(403);
  expect(m.publish).not.toHaveBeenCalled();
  expect((await POST(req())).status).toBe(200);
  vi.stubEnv("ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED","1");
  expect((await (await GET(req(null,undefined,"GET"))).json()).availabilityPublicationAllowed).toBe(true);
  expect((await POST(req({...body,configuration:draft}))).status).toBe(200);
 });
 it("reports stale publication and unavailable service without leaking details",async()=>{
  m.publish.mockRejectedValueOnce(Error("BUILDER_CAPABILITY_REVISION_CONFLICT"));expect((await POST(req())).status).toBe(409);m.publish.mockRejectedValueOnce(Error("private database details"));const res=await POST(req());expect(res.status).toBe(503);expect(await res.text()).not.toContain("private database details");
 });
});
