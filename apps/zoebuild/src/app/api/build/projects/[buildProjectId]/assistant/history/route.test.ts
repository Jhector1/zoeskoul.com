import {beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({access:vi.fn(),project:vi.fn(),head:vi.fn(),revisions:vi.fn(),messages:vi.fn(),transaction:vi.fn()}));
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
  mocks.transaction.mockImplementation(async (fn)=>fn({codeProject:{findFirst:mocks.head},codeProjectRevision:{findMany:mocks.revisions},zoeBuildChatMessage:{findMany:mocks.messages}}));
  mocks.revisions.mockResolvedValue(links);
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
