import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),update:vi.fn(),limit:vi.fn(),origin:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{user:{update:m.update}}}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:m.limit}));
vi.mock("@zoeskoul/platform-server/http",()=>({bodyJsonResponse:(body:unknown,status=200)=>Response.json(body,{status}),enforceSameOriginPost:m.origin}));
import {PUT} from "./route";
const req=(value:unknown)=>new Request("https://build.zoeskoul.com/api/profile",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});
beforeEach(()=>{vi.clearAllMocks();m.access.mockResolvedValue({userId:"owner"});m.limit.mockResolvedValue({ok:true});m.origin.mockReturnValue(true);m.update.mockResolvedValue({id:"owner",name:"New name",email:"owner@example.invalid",image:null});});
describe("same-origin shared profile edit",()=>{
 it("updates only the authenticated owner's display name and preserves avatar",async()=>{expect((await PUT(req({name:" New name "}))).status).toBe(200);expect(m.update).toHaveBeenCalledWith({where:{id:"owner"},data:{name:"New name"},select:{id:true,name:true,email:true,image:true}});});
 it("rejects cross-origin, missing session and rate-limited writes",async()=>{m.origin.mockReturnValueOnce(false);expect((await PUT(req({name:"x"}))).status).toBe(403);m.access.mockResolvedValueOnce({userId:null});expect((await PUT(req({name:"x"}))).status).toBe(401);m.limit.mockResolvedValueOnce({ok:false});expect((await PUT(req({name:"x"}))).status).toBe(429);expect(m.update).not.toHaveBeenCalled();});
 it("rejects owner override, email and avatar mutation, and invalid names",async()=>{for(const body of [{name:"x",id:"foreign"},{name:"x",email:"other@example.invalid"},{name:"x",image:null},{name:" "},{name:"x".repeat(61)}])expect((await PUT(req(body))).status).toBe(400);expect(m.update).not.toHaveBeenCalled();});
 it("bounds input and fails closed when authority is unavailable",async()=>{expect((await PUT(req({name:"x".repeat(2500)}))).status).toBe(413);m.access.mockRejectedValueOnce(Error());expect((await PUT(req({name:"x"}))).status).toBe(503);expect(m.update).not.toHaveBeenCalled();});
});
