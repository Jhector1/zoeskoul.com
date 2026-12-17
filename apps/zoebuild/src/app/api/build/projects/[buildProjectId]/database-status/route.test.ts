import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),find:vi.fn(),limit:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:m.find}}}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:m.limit}));
vi.mock("@zoeskoul/platform-server/http",()=>({bodyJsonResponse:(body:unknown,status=200)=>Response.json(body,{status})}));
import {GET} from "./route";
const req=()=>new Request("https://build.zoeskoul.com/api/build/projects/project/database-status");
const ctx={params:Promise.resolve({buildProjectId:"project"})};
beforeEach(()=>{vi.clearAllMocks();m.access.mockResolvedValue({userId:"owner"});m.limit.mockResolvedValue({ok:true});m.find.mockResolvedValue({id:"project",resources:[{status:"ready",config:{environment:"development",ownerId:"owner",database:"secret-name",migrationSecretRef:"secret-ref"}}]});});
describe("owner database allocation overview",()=>{
 it("returns only verified ownership and safe allocation metadata",async()=>{const r=await GET(req(),ctx);expect(r.status).toBe(200);expect(await r.json()).toEqual({ok:true,databases:[{environment:"development",status:"allocated"}]});expect(m.find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({id:"project",codeProject:expect.objectContaining({ownerId:"owner",archivedAt:null})})}));});
 it("refuses unauthenticated and missing projects",async()=>{m.access.mockResolvedValueOnce({userId:null});expect((await GET(req(),ctx)).status).toBe(401);expect(m.find).not.toHaveBeenCalled();m.find.mockResolvedValueOnce(null);expect((await GET(req(),ctx)).status).toBe(404);});
 it("rejects foreign or ambiguous allocation records",async()=>{m.find.mockResolvedValueOnce({resources:[{status:"ready",config:{ownerId:"foreign",environment:"development"}}]});expect((await GET(req(),ctx)).status).toBe(503);const row={status:"ready",config:{ownerId:"owner",environment:"development"}};m.find.mockResolvedValueOnce({resources:[row,row]});expect((await GET(req(),ctx)).status).toBe(503);});
 it("distinguishes an unavailable authority and rate limit",async()=>{m.access.mockRejectedValueOnce(Error());expect((await GET(req(),ctx)).status).toBe(503);m.limit.mockResolvedValueOnce({ok:false});expect((await GET(req(),ctx)).status).toBe(429);expect(m.find).not.toHaveBeenCalled();});
});
