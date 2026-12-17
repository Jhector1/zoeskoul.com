import {beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({access:vi.fn(),project:vi.fn(),head:vi.fn(),revisions:vi.fn(),messages:vi.fn(),cursor:vi.fn(),transaction:vi.fn()}));
vi.mock("@zoeskoul/build-application",()=>({BuildAccessError:class extends Error{},getBuildProjectCommand:mocks.project}));
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:()=>true,exceedsContentLength:()=>false}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:mocks.transaction}}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:mocks.access}));
vi.mock("@/lib/build/readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({})}));
vi.mock("@zoeskoul/db",()=>({Prisma:{TransactionIsolationLevel:{Serializable:"Serializable"}}}));
import {GET} from "./route";

const first={clientTurnId:"10372f53-65e6-4ba8-883d-000000000001",role:"user",text:"Earlier prompt",savedVersion:13};
const second={clientTurnId:"10372f53-65e6-4ba8-883d-000000000002",role:"assistant",text:"Later reply",savedVersion:15};
const req=(savedVersion=15,sourceVersion=15)=>new Request(`http://localhost/api/history?savedVersion=${savedVersion}&sourceVersion=${sourceVersion}`);
const ctx={params:Promise.resolve({buildProjectId:"project-a"})};
const date=(n:number)=>new Date(n*1000);
const late={...first,clientTurnId:"10372f53-65e6-4ba8-883d-000000000003",text:"Later visit to V13"};
const links=[{version:15,meta:{baseVersion:13},createdAt:date(15),note:null},
  {version:13,meta:{},createdAt:date(13),note:null}];

beforeEach(()=>{
  vi.resetAllMocks();
  mocks.access.mockResolvedValue({userId:"owner-a"});
  mocks.project.mockResolvedValue({codeProjectId:"code-a",status:"draft"});
  mocks.head.mockResolvedValue({currentVersion:15,meta:{}});
  mocks.transaction.mockImplementation(async (fn)=>fn({codeProject:{findFirst:mocks.head},zoeBuildChatLineage:{findMany:mocks.revisions},zoeBuildChatMessage:{findMany:mocks.messages,findFirst:mocks.cursor}}));
  mocks.revisions.mockImplementation(async query=>links.filter(row=>row.version<=query.where.version.lte));
  const turns=[{row:first,createdAt:date(14)},{row:second,createdAt:date(16)},{row:late,createdAt:date(17)}];
  mocks.messages.mockImplementation(async (query)=>turns.filter(({row,createdAt})=>
    typeof query.where.savedVersion==="number" ? row.savedVersion===query.where.savedVersion :
      query.where.OR.some((ancestor:{savedVersion:number;createdAt:{lt:Date}})=>
        ancestor.savedVersion===row.savedVersion && createdAt<ancestor.createdAt.lt))
    .reverse().slice(0,query.take).map(({row})=>query.select.savedVersion ? row :
      {clientTurnId:row.clientTurnId,role:row.role,text:row.text}));
});

describe("Owner-scoped selected transcript route",()=>{
  it("returns proven ancestors and selected tail in a serializable read",async()=>{
    const res=await GET(req(),ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body=await res.json();
    expect(body.timeline).toEqual([first,second]);
    expect(body.messages).toEqual([{clientTurnId:second.clientTurnId,role:second.role,text:second.text}]);
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
    expect(mocks.revisions).toHaveBeenCalledWith(expect.objectContaining({where:{buildProjectId:"project-a",version:{lte:15}}}));
    expect(mocks.head).toHaveBeenCalledWith(expect.objectContaining({where:{id:"code-a",ownerId:"owner-a",archivedAt:null}}));
    expect(mocks.messages).toHaveBeenNthCalledWith(2,expect.objectContaining({where:{buildProjectId:"project-a",OR:[{savedVersion:13,createdAt:{lt:date(15)}}]},take:119}));
  });
  it("hides later versions while retaining messages written in the selected bucket",async()=>{
    mocks.head.mockResolvedValue({currentVersion:16,meta:{activeHistoryVersion:13,activeHistorySourceVersion:16}});
    const res=await GET(req(13,16),ctx), body=await res.json();
    expect(res.status).toBe(200);
    expect(body.timeline).toEqual([first,late]);
    expect(body.messages.map((t:{clientTurnId:string})=>t.clientTurnId)).toEqual([first.clientTurnId,late.clientTurnId]);
    expect(mocks.messages).toHaveBeenCalledTimes(1);
  });
  it("does not include abandoned V15 in a descendant of restored V13",async()=>{
    mocks.head.mockResolvedValue({currentVersion:18,meta:{activeHistoryVersion:13,activeHistorySourceVersion:16}});
    mocks.revisions.mockResolvedValue([{version:18,meta:{baseVersion:16,activeHistoryVersion:13,activeHistorySourceVersion:16},createdAt:date(18),note:null},...links]);
    const res=await GET(req(18,18),ctx),body=await res.json();
    expect(res.status).toBe(200);
    expect(body.timeline).toEqual([first,late]);
    expect(body.messages).toEqual([]);
  });
  it("does not guess a prefix when revision ancestry is missing",async()=>{
    mocks.revisions.mockResolvedValue([]);
    const res=await GET(req(),ctx),body=await res.json();
    expect(body.timeline).toEqual([second]);
    expect(mocks.messages).toHaveBeenCalledTimes(1);
  });
  it("refuses stale scope without reading any messages",async()=>{
    const res=await GET(req(13,14),ctx);
    expect(res.status).toBe(409);
    expect(mocks.messages).not.toHaveBeenCalled();
  });
  it("never reads a missing or unauthorized project's timeline",async()=>{
    mocks.project.mockResolvedValue(null);
    expect((await GET(req(),ctx)).status).toBe(404);
    expect(mocks.messages).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue({userId:null});
    expect((await GET(req(),ctx)).status).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it("does not read an archived or unowned source head",async()=>{
    mocks.head.mockResolvedValue(null);
    expect((await GET(req(),ctx)).status).toBe(404);
    expect(mocks.messages).not.toHaveBeenCalled();
  });
});


it("paginates only before an owner-authorized cursor in the selected ancestry",async()=>{
  mocks.cursor.mockResolvedValue({id:"cursor-id",createdAt:date(16)});
  mocks.messages.mockResolvedValueOnce([first]);
  const response=await GET(new Request(`http://localhost/api/history?savedVersion=15&sourceVersion=15&before=${second.clientTurnId}`),ctx);
  expect(response.status).toBe(200);
  expect((await response.json()).timeline).toEqual([first]);
  expect(mocks.cursor).toHaveBeenCalledWith(expect.objectContaining({where:{buildProjectId:"project-a",clientTurnId:second.clientTurnId,OR:[{savedVersion:15},{savedVersion:13,createdAt:{lt:date(15)}}]}}));
  expect(mocks.messages).toHaveBeenCalledWith(expect.objectContaining({where:{buildProjectId:"project-a",AND:[{OR:[{savedVersion:15},{savedVersion:13,createdAt:{lt:date(15)}}]},{OR:[{createdAt:{lt:date(16)}},{createdAt:date(16),id:{lt:"cursor-id"}}]}]}}));
});
it("refuses a cursor outside the selected branch before reading older history",async()=>{
  mocks.cursor.mockResolvedValue(null);
  const response=await GET(new Request(`http://localhost/api/history?savedVersion=15&sourceVersion=15&before=${second.clientTurnId}`),ctx);
  expect(response.status).toBe(409);expect(mocks.messages).not.toHaveBeenCalled();
});
it("does not let activity consume the selected conversational context",async()=>{
  const activity={clientTurnId:"10372f53-65e6-4ba8-883d-000000000004",role:"activity",text:JSON.stringify({kind:"commentary",text:"Working"})};
  mocks.messages.mockResolvedValueOnce([activity,{clientTurnId:second.clientTurnId,role:second.role,text:second.text}]);
  mocks.messages.mockResolvedValueOnce([{clientTurnId:second.clientTurnId,role:second.role,text:second.text}]);
  mocks.messages.mockResolvedValueOnce([first]);
  const response=await GET(req(),ctx);expect(response.status).toBe(200);const body=await response.json();
  expect(body.messages).toEqual([{clientTurnId:second.clientTurnId,role:second.role,text:second.text}]);
  expect(body.timeline).toEqual([first,second,{...activity,savedVersion:15}]);
  expect(mocks.messages).toHaveBeenNthCalledWith(2,expect.objectContaining({where:{buildProjectId:"project-a",savedVersion:15,role:{in:["user","assistant"]}}}));
});


it("includes the exact missing parent bucket before the child commit, without guessing other versions",async()=>{
  mocks.revisions.mockResolvedValue([links[0],{version:12,meta:{},createdAt:date(12),note:null}]);
  const res=await GET(req(),ctx),body=await res.json();
  expect(res.status).toBe(200);
  // The earlier prompt survives; the later visit to the missing parent does not.
  expect(body.timeline).toEqual([first,second]);
  expect(mocks.messages).toHaveBeenNthCalledWith(2,expect.objectContaining({where:{buildProjectId:"project-a",OR:[{savedVersion:13,createdAt:{lt:date(15)}}]}}));
});
it("allows pagination through the same exact missing parent bucket",async()=>{
  mocks.revisions.mockResolvedValue([links[0],{version:12,meta:{},createdAt:date(12),note:null}]);
  mocks.cursor.mockResolvedValue({id:"cursor-id",createdAt:date(16)});
  mocks.messages.mockResolvedValueOnce([first]);
  const response=await GET(new Request(`http://localhost/api/history?savedVersion=15&sourceVersion=15&before=${second.clientTurnId}`),ctx);
  expect(response.status).toBe(200);expect((await response.json()).timeline).toEqual([first]);
  expect(mocks.cursor).toHaveBeenCalledWith(expect.objectContaining({where:{buildProjectId:"project-a",clientTurnId:second.clientTurnId,OR:[{savedVersion:15},{savedVersion:13,createdAt:{lt:date(15)}}]}}));
});

it("retrieves old history beyond 256 revision records with bounded filters and database-ordered merges",async()=>{
  const rows=Array.from({length:600},(_,i)=>({version:600-i,meta:i===599?{}:{baseVersion:599-i},createdAt:date(600-i),note:null}));
  mocks.head.mockResolvedValue({currentVersion:600,meta:{}});
  mocks.revisions.mockImplementation(async q=>rows.filter(row=>row.version<=q.where.version.lte).slice(0,q.take));
  const early={...first,savedVersion:1,id:"old"};const middle={...late,savedVersion:300,id:"middle"};const latest={...second,savedVersion:599,id:"new"};
  const all=[latest,middle,early];
  mocks.messages.mockImplementation(async q=>{
    if(q.where.savedVersion===600)return [];
    if(q.where.id?.in)return all.filter(row=>q.where.id.in.includes(row.id)).slice(0,q.take);
    expect(q.where.OR.length).toBeLessThanOrEqual(256);
    return all.filter(row=>q.where.OR.some((scope:{savedVersion:number})=>scope.savedVersion===row.savedVersion));
  });
  const res=await GET(req(600,600),ctx);expect(res.status).toBe(200);
  expect((await res.json()).timeline.map((row:{savedVersion:number})=>row.savedVersion)).toEqual([1,300,599]);
  expect(mocks.revisions.mock.calls.map(([q])=>q.where.version.lte)).toEqual([600,344,88]);
  expect(mocks.messages.mock.calls.filter(([q])=>q.where.id?.in).every(([q])=>q.where.id.in.length<=240)).toBe(true);
});

it("paginates through more than 256 retained lineage buckets and rejects an unrelated cursor",async()=>{
  const rows=Array.from({length:600},(_,i)=>({version:600-i,meta:i===599?{}:{baseVersion:599-i},createdAt:date(600-i),note:null}));
  mocks.head.mockResolvedValue({currentVersion:600,meta:{}});
  mocks.revisions.mockImplementation(async q=>rows.filter(row=>row.version<=q.where.version.lte).slice(0,q.take));
  const cursor={id:"cursor-id",createdAt:date(301)};
  mocks.cursor.mockImplementation(async q=>q.where.OR.some((scope:{savedVersion:number})=>scope.savedVersion===300)?cursor:null);
  const earlier={...first,savedVersion:1,id:"old"}, middle={...late,savedVersion:299,id:"middle"};
  const all=[middle,earlier];
  mocks.messages.mockImplementation(async q=>{
    if(q.where.id?.in)return all.filter(row=>q.where.id.in.includes(row.id)).slice(0,q.take);
    const scopes=q.where.AND[0].OR;expect(scopes.length).toBeLessThanOrEqual(256);
    expect(q.where.AND[1].OR).toEqual([{createdAt:{lt:cursor.createdAt}},{createdAt:cursor.createdAt,id:{lt:cursor.id}}]);
    return all.filter(row=>scopes.some((scope:{savedVersion:number})=>scope.savedVersion===row.savedVersion));
  });
  const response=await GET(new Request(`http://localhost/api/history?savedVersion=600&sourceVersion=600&before=${second.clientTurnId}`),ctx);
  expect(response.status).toBe(200);expect((await response.json()).timeline.map((row:{savedVersion:number})=>row.savedVersion)).toEqual([1,299]);
  expect(mocks.cursor).toHaveBeenCalledTimes(2);
  mocks.cursor.mockResolvedValue(null);mocks.messages.mockClear();
  expect((await GET(new Request(`http://localhost/api/history?savedVersion=600&sourceVersion=600&before=${second.clientTurnId}`),ctx)).status).toBe(409);
  expect(mocks.messages).not.toHaveBeenCalled();
});
