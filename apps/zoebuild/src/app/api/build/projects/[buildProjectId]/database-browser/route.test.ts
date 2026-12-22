import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),find:vi.fn(),limit:vi.fn(),read:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:m.find}}}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:m.limit}));
vi.mock("@/lib/build/projectDatabaseBrowserClient",()=>({requestProjectDatabaseBrowser:m.read}));
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:()=>true}));
import {GET,POST} from "./route";
const ctx={params:Promise.resolve({buildProjectId:"project"})};
const req=(q="")=>new Request("https://build.zoeskoul.com/api/build/projects/project/database-browser"+q);
beforeEach(()=>{vi.clearAllMocks();m.access.mockResolvedValue({userId:"owner"});m.find.mockResolvedValue({id:"project"});m.limit.mockResolvedValue({ok:true});m.read.mockResolvedValue({kind:"tables",tables:[],truncated:false});});
describe("database browser owner route",()=>{
 it("derives the authority owner from the current session",async()=>{const r=await GET(req(),ctx);expect(r.status).toBe(200);expect(r.headers.get("cache-control")).toContain("no-store");expect(m.read).toHaveBeenCalledWith({ownerId:"owner",projectId:"project",request:{action:"tables"}});expect(m.find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({codeProject:expect.objectContaining({ownerId:"owner",visibility:"private",archivedAt:null})})}));});
 it("denies an unauthenticated or foreign project",async()=>{m.access.mockResolvedValueOnce({userId:null});expect((await GET(req(),ctx)).status).toBe(401);m.find.mockResolvedValueOnce(null);expect((await GET(req(),ctx)).status).toBe(404);expect(m.read).not.toHaveBeenCalled();});
 it("rejects production, arbitrary SQL, and duplicate inputs",async()=>{for(const q of ["?environment=production","?sql=SELECT+1","?table=orders&offset=0&offset=20","?table=_prisma_migrations&offset=0"])expect((await GET(req(q),ctx)).status).toBe(400);expect(m.read).not.toHaveBeenCalled();});
 it("bounds repeated requests and redacts private failures",async()=>{m.limit.mockResolvedValueOnce({ok:false});expect((await GET(req(),ctx)).status).toBe(429);m.read.mockRejectedValueOnce(Error("secret-private-detail"));const r=await GET(req(),ctx);expect(r.status).toBe(503);expect(await r.json()).toEqual({code:"DATABASE_BROWSER_UNAVAILABLE"});});
});

const edit={action:"update",table:"products",column:"name",token:"abc."+"a".repeat(64),value:"updated"};
const post=(body:unknown=edit,headers:Record<string,string>={})=>POST(new Request(req().url,{method:"POST",headers:{"content-type":"application/json","sec-fetch-site":"same-origin",origin:process.env.APP_ORIGIN??"https://build.zoeskoul.com",...headers},body:JSON.stringify(body)}),ctx);
describe("manual database record edit route",()=>{
 it("uses a separate same-origin POST with the actual session owner",async()=>{m.read.mockResolvedValueOnce({kind:"update",updated:true});expect((await post()).status).toBe(200);expect(m.read).toHaveBeenCalledWith({ownerId:"owner",projectId:"project",request:edit});});
 it("rejects a cross-origin or foreign project edit before dispatch",async()=>{expect((await post(edit,{origin:"https://other.example"})).status).toBe(403);m.find.mockResolvedValueOnce(null);expect((await post()).status).toBe(404);expect(m.read).not.toHaveBeenCalled();});
 it("rejects production, SQL, invalid values and oversized bodies",async()=>{for(const value of [{...edit,environment:"production"},{...edit,sql:"UPDATE x"},{...edit,value:7}])expect((await post(value)).status).toBe(400);expect((await post({...edit,value:"x".repeat(5000)})).status).toBe(413);expect(m.read).not.toHaveBeenCalled();});
 it("does not dispatch after authority changes",async()=>{m.access.mockResolvedValueOnce({userId:"owner"}).mockResolvedValueOnce({userId:"other"});expect((await post()).status).toBe(401);expect(m.read).not.toHaveBeenCalled();});
 it("reports a stale token as conflict and never retries an unconfirmed mutation",async()=>{m.read.mockResolvedValueOnce({kind:"update",updated:false});expect((await post()).status).toBe(409);m.read.mockRejectedValueOnce(Error("private detail"));const r=await post();expect(r.status).toBe(503);expect(await r.json()).toEqual({code:"DATABASE_EDIT_UNCONFIRMED"});expect(m.read).toHaveBeenCalledTimes(2);});
});

it("dispatches insert and delete only through the same owner-scoped mutation route",async()=>{
 for(const body of [{action:"insert",table:"products",token:edit.token,values:[{column:"name",value:"test"}]},{action:"delete",table:"products",token:edit.token}]){
  m.read.mockResolvedValueOnce({kind:body.action,changed:true});expect((await post(body)).status).toBe(200);expect(m.read).toHaveBeenLastCalledWith({ownerId:"owner",projectId:"project",request:body});
  expect((await post({...body,environment:"production"})).status).toBe(400);
 }
 expect(m.read).toHaveBeenCalledTimes(2);
});

it("accepts bounded private-body reads through the same owner authority without mutation",async()=>{
 const body={action:"rows",table:"products",offset:0,query:{search:"private term",sort:{column:"id",direction:"desc"}}};
 m.read.mockResolvedValueOnce({kind:"rows",table:"products",offset:0,columns:[],rows:[],more:false,columnsTruncated:false});
 expect((await post(body)).status).toBe(200);expect(m.read).toHaveBeenLastCalledWith({ownerId:"owner",projectId:"project",request:body});expect(m.limit).toHaveBeenLastCalledWith("zoebuild-database-browser:owner",{bucket:"zoebuild-database-browser",limit:30,window:"1 m"});
 expect((await post({...body,query:{sql:"SELECT 1"}})).status).toBe(400);
 expect((await post(body,{origin:"https://other.example"})).status).toBe(403);
 m.read.mockRejectedValueOnce(Error("private detail"));expect(await (await post(body)).json()).toEqual({code:"DATABASE_BROWSER_UNAVAILABLE"});
});


it("dispatches explicit production reads through the same authenticated private authority",async()=>{
 const request={action:"tables"},body={environment:"production",request};
 expect((await post(body)).status).toBe(200);
 expect(m.read).toHaveBeenCalledWith({ownerId:"owner",projectId:"project",environment:"production",request});
 expect((await post(body,{origin:"https://other.example"})).status).toBe(403);
 m.find.mockResolvedValueOnce(null);expect((await post(body)).status).toBe(404);
 m.access.mockResolvedValueOnce({userId:"owner"}).mockResolvedValueOnce({userId:"other"});expect((await post(body)).status).toBe(401);
 for(const invalid of [{...body,ownerId:"other"},{...body,allocationId:"a".repeat(32)},{...body,request:edit},{...body,request:{action:"rows",table:"Products",offset:0,schemaOnly:true}}])expect((await post(invalid)).status).toBe(400);
 expect(m.read).toHaveBeenCalledTimes(1);
 m.access.mockResolvedValueOnce({userId:"owner"}).mockResolvedValueOnce({userId:"owner"}).mockResolvedValueOnce({userId:"other"});expect((await post(body)).status).toBe(401);
});

it("dispatches explicitly confirmed production edits and denies unconfirmed inserts or forged scope",async()=>{
 const body={environment:"production",confirmed:true,request:edit};
 m.read.mockResolvedValueOnce({kind:"update",updated:true});expect((await post(body)).status).toBe(200);expect(m.read).toHaveBeenLastCalledWith({ownerId:"owner",projectId:"project",...body});
 expect((await post({...body,confirmed:false})).status).toBe(400);expect((await post({...body,ownerId:"other"})).status).toBe(400);
 expect((await post({environment:"production",request:{action:"insert",table:"products",token:edit.token,values:[]}})).status).toBe(400);
 expect((await post(body,{origin:"https://other.example"})).status).toBe(403);expect(m.read).toHaveBeenCalledTimes(1);
 m.read.mockRejectedValueOnce(Error("unconfirmed"));expect(await (await post(body)).json()).toEqual({code:"DATABASE_EDIT_UNCONFIRMED"});expect(m.read).toHaveBeenCalledTimes(2);
});
it("requests production edit references only via the explicit rows envelope",async()=>{
 const body={environment:"production",editMode:true,request:{action:"rows",table:"products",offset:0}};
 m.read.mockResolvedValueOnce({kind:"rows",table:"products",offset:0,columns:[],rows:[],more:false,columnsTruncated:false});expect((await post(body)).status).toBe(200);expect(m.read).toHaveBeenLastCalledWith({ownerId:"owner",projectId:"project",...body});
 expect((await post({...body,confirmed:true})).status).toBe(400);expect((await post({...body,request:{action:"tables"}})).status).toBe(400);
});

it("dispatches a confirmed production insert once through the same authenticated route",async()=>{
 const body={environment:"production",confirmed:true,request:{action:"insert",table:"products",token:edit.token,values:[{column:"name",value:"new"}]}};
 m.read.mockResolvedValueOnce({kind:"insert",changed:true});expect((await post(body)).status).toBe(200);expect(m.read).toHaveBeenLastCalledWith({ownerId:"owner",projectId:"project",...body});
 m.read.mockResolvedValueOnce({kind:"insert",changed:false});expect((await post(body)).status).toBe(409);expect(m.read).toHaveBeenCalledTimes(2);
});
it("rejects the private production command preparation envelope at the public HTTP boundary",async()=>{
 for(const request of [{action:"rows",table:"Products",offset:0,prepareInsert:true},{action:"rows",table:"Products",offset:0,prepareTarget:{keyColumn:"id",keyValue:"7"}}]){
  expect((await post({environment:"production",editMode:true,commandPreparation:true,request})).status).toBe(400);
 }
 expect(m.read).not.toHaveBeenCalled();
});


describe("delegated administrator database browser authority",()=>{
 const support={userId:"owner",supportActor:{userId:"admin",targetId:"owner",reason:"Customer support",sessionHash:"a".repeat(64)}};
 it("uses the customer's project scope for supported reads and confirmed edits",async()=>{
  m.access.mockResolvedValue(support);
  expect((await GET(req(),ctx)).status).toBe(200);
  expect(m.read).toHaveBeenLastCalledWith({ownerId:"owner",projectId:"project",request:{action:"tables"}});
  const body={environment:"production",confirmed:true,request:edit};
  m.read.mockResolvedValueOnce({kind:"update",updated:true});
  expect((await post(body)).status).toBe(200);
  expect(m.read).toHaveBeenLastCalledWith({ownerId:"owner",projectId:"project",...body});
 });
 it("denies a different or missing delegation before dispatch, even for the same customer",async()=>{
  for(const replacement of [{userId:"owner"},{...support,supportActor:{...support.supportActor,sessionHash:"b".repeat(64)}},{...support,supportActor:{...support.supportActor,userId:"other-admin"}}]){
   m.access.mockResolvedValueOnce(support).mockResolvedValueOnce(replacement);
   expect((await post()).status).toBe(401);
   m.access.mockResolvedValueOnce(support).mockResolvedValueOnce(replacement);
   expect((await GET(req(),ctx)).status).toBe(401);
  }
  expect(m.read).not.toHaveBeenCalled();
 });
 it("discards a read result when the delegated session is revoked during the read",async()=>{
  m.access.mockResolvedValueOnce(support).mockResolvedValueOnce(support).mockResolvedValueOnce({userId:"owner"});
  expect((await GET(req(),ctx)).status).toBe(401);
  expect(m.read).toHaveBeenCalledOnce();
 });
});
