import {beforeEach,describe,expect,it,vi} from "vitest";
const mock=vi.hoisted(()=>({open:vi.fn(),allowed:vi.fn(()=>true)}));
vi.mock("node:fs/promises",()=>({open:mock.open}));
vi.mock("@/lib/http/appCors",()=>({isAppOriginAllowed:mock.allowed,appCorsJson:(_request:Request,body:unknown,init?:ResponseInit)=>Response.json(body,init),appCorsPreflight:()=>new Response(null,{status:204})}));
import {GET} from "./route";
const request=()=>new Request("https://zoeskoul.com/api/zoebuild/maintenance");
const status={schema:1,updateId:"a".repeat(16),phase:"draining",updatedAt:"2026-12-15T12:21:00Z"};
function file(value:unknown,metadata:Record<string,unknown>={}){
 const bytes=Buffer.from(JSON.stringify(value));const close=vi.fn(async()=>{});
 mock.open.mockResolvedValue({stat:async()=>({uid:0,nlink:1,mode:0o100644,size:bytes.length,isFile:()=>true,...metadata}),read:async(buffer:Buffer)=>{bytes.copy(buffer);return {bytesRead:bytes.length};},close});return close;
}
describe("public maintenance status",()=>{
 beforeEach(()=>{mock.open.mockReset();mock.allowed.mockReturnValue(true);});
 it("projects only public fields and closes the file",async()=>{const close=file({...status,secret:"not-public"});const r=await GET(request());expect(r.status).toBe(200);expect(await r.json()).toEqual(status);expect(close).toHaveBeenCalledTimes(1);});
 it("fails closed on untrusted ownership, type, size, unknown phase or origin",async()=>{for(const meta of [{uid:1000},{nlink:2},{mode:0o100666},{size:4097},{isFile:()=>false}]){file(status,meta);expect((await GET(request())).status).toBe(503);}file({...status,phase:"fake"});expect((await GET(request())).status).toBe(503);mock.allowed.mockReturnValue(false);expect((await GET(request())).status).toBe(403);});
 it("forwards validated milestone progress without exposing journal data",async()=>{file({...status,progress:15,private:"hidden"});expect(await (await GET(request())).json()).toEqual({...status,progress:15});file({...status,phase:"completed",progress:100});expect((await GET(request())).status).toBe(200);});
 it("rejects impossible or malformed progress",async()=>{for(const [phase,progress] of [["draining",100],["completed",95],["attention",50],["recovering",10],["restored",100],["draining",-1],["draining",1.5],["draining","15"],["draining",null]]){file({...status,phase,progress});expect((await GET(request())).status).toBe(503);}});
 it("never invents success when the status file is missing",async()=>{mock.open.mockRejectedValue(new Error("missing"));const r=await GET(request());expect(r.status).toBe(503);expect(await r.json()).toEqual({phase:"unknown"});});
});
