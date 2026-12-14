import { describe,it,expect,vi,afterEach,beforeEach } from "vitest";
vi.mock("server-only",()=>({}));
const m=vi.hoisted(()=>({access:vi.fn(),owned:vi.fn(),transaction:vi.fn(),feature:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:m.owned},$transaction:m.transaction}}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:m.feature}));
vi.mock("./currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("./cloudflareR2MediaServer",()=>({}));
vi.mock("./privatePublishControl",()=>({}));
vi.mock("./hostedFencedPublication",()=>({}));
vi.mock("./hostedFencedRelease",()=>({}));
import { manageHostedPublication,parseFencedManagement } from "./hostedFencedManagement";
const id="project-one";
const context={params:Promise.resolve({buildProjectId:id})};
const req=()=>new Request("https://build.example.com/api/build/projects/project-one/publish/manage");
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOEBUILD_HOSTED_FENCED_PRODUCTION","0");m.access.mockResolvedValue({userId:"owner-one"});m.owned.mockResolvedValue({id});m.feature.mockResolvedValue(null);});
afterEach(()=>vi.unstubAllEnvs());
const headers=(action:string,generation="9007199254740993",extra:Record<string,string>={})=>new Headers({"x-zoebuild-release-action":action,"x-zoebuild-fenced-generation":generation,...extra});
describe("fenced UI management contract",()=>{
 it("does not leak hosting configuration before authentication and ownership",async()=>{
  m.access.mockResolvedValueOnce({userId:null});expect((await manageHostedPublication(req(),context)).status).toBe(401);expect(m.owned).not.toHaveBeenCalled();
  m.owned.mockResolvedValueOnce(null);expect((await manageHostedPublication(req(),context)).status).toBe(404);
 });
 it("returns explicit infrastructure unavailability to the owner instead of a pilot 404",async()=>{
  const response=await manageHostedPublication(req(),context);expect(response.status).toBe(503);expect(await response.json()).toEqual({ok:false,code:"BUILD_HOSTING_UNAVAILABLE"});
 });
 it("preserves exact bigint generations",()=>{expect(parseFencedManagement(headers("unpublish"))?.generation).toBe(9007199254740993n);for(const x of ["-1","01","9223372036854775807","1.0",""])expect(parseFencedManagement(headers("unpublish",x))).toBeNull();});
 it("requires exact target for rollback",()=>{expect(parseFencedManagement(headers("restore"))).toBeNull();expect(parseFencedManagement(headers("restore","1",{"x-zoebuild-release-target":"a".repeat(64)}))?.action).toBe("restore");});
 it("requires explicit pending operation for recovery or redispatch",()=>{for(const action of ["recover","retry"]){expect(parseFencedManagement(headers(action))).toBeNull();expect(parseFencedManagement(headers(action,"1",{"x-zoebuild-fenced-operation":"operation-one"}))?.operationId).toBe("operation-one");}expect(parseFencedManagement(headers("unpublish","1",{"x-zoebuild-fenced-operation":"operation-one"}))).toBeNull();});
});


describe("canonical editor ingress for committed history",()=>{
 const env={ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com",APP_ORIGIN:"https://build.example.com",ZOEBUILD_EDITOR_ORIGIN:"https://build.example.com"};
 const ingress={host:"build.example.com","x-forwarded-host":"build.example.com","x-forwarded-proto":"https"};
 const proxied=(headers:Record<string,string>=ingress)=>new Request("http://127.0.0.1:3000/api/build/projects/project-one/publish/manage",{headers});
 it("reaches the committed history transaction through the private Next listener",async()=>{
  for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);
  // Prove the route reaches its existing transaction without changing the history protocol.
  m.transaction.mockResolvedValueOnce({history:{releases:[],active:null,command:null,pending:null}});
  const response=await manageHostedPublication(proxied(),context);
  expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,history:{releases:[],active:null,command:null,pending:null,publishDenialCode:null}});
  expect(m.transaction).toHaveBeenCalledTimes(1);
 });
 it("reports plan denial without hiding retained history or unpublish access",async()=>{
  for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);
  m.feature.mockResolvedValueOnce({code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403});
  m.transaction.mockResolvedValueOnce({history:{releases:[{deploymentId:"retained",restoreAvailable:true}],active:null,command:null,pending:null,unpublishAvailable:true}});
  const response=await manageHostedPublication(proxied(),context);expect(response.status).toBe(200);
  const data=await response.json();expect(data.history.publishDenialCode).toBe("BUILDER_V1_FEATURE_NOT_INCLUDED");expect(data.history.releases[0].restoreAvailable).toBe(false);expect(data.history.unpublishAvailable).toBe(true);
 });
 it("does not read history for a foreign host, missing HTTPS or foreign owner",async()=>{
  for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);
  for(const headers of [{...ingress,host:"evil.example"},{...ingress,"x-forwarded-proto":"http"}]){
   const response=await manageHostedPublication(proxied(headers),context);
   expect(response.status).toBe(403);expect(await response.json()).toEqual({ok:false,code:"BUILD_HOSTED_CONTROL_ORIGIN_MISMATCH"});
  }
  m.owned.mockResolvedValueOnce(null);expect((await manageHostedPublication(proxied(),context)).status).toBe(404);
  expect(m.transaction).not.toHaveBeenCalled();
 });
});
