import { describe,it,expect,vi,afterEach,beforeEach } from "vitest";
vi.mock("server-only",()=>({}));
const m=vi.hoisted(()=>({access:vi.fn(),owned:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:m.owned}}}));
vi.mock("./currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("./cloudflareR2MediaServer",()=>({}));
vi.mock("./privatePublishControl",()=>({}));
vi.mock("./hostedFencedPublication",()=>({}));
vi.mock("./hostedFencedRelease",()=>({}));
import { manageHostedPublication,parseFencedManagement } from "./hostedFencedManagement";
const id="project-one";
const context={params:Promise.resolve({buildProjectId:id})};
const req=()=>new Request("https://build.example.com/api/build/projects/project-one/publish/manage");
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOEBUILD_HOSTED_FENCED_PRODUCTION","0");m.access.mockResolvedValue({userId:"owner-one"});m.owned.mockResolvedValue({id});});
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
