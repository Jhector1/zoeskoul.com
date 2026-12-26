import {beforeEach,describe,expect,it,vi} from "vitest";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {runnerPost} from "@zoeskoul/platform-server/server/runnerClient";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {explicitPreviewReply} from "@/lib/build/controlOwnedPreviews";
import {parseExplicitPreviewCommand} from "@/lib/build/previewOwnerSessions";
import {POST} from "./route";
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{platformResourceAccount:{findUnique:vi.fn()},buildProject:{findMany:vi.fn(),findFirst:vi.fn(),count:vi.fn()}}}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({runnerPost:vi.fn(),RunnerHttpError:class RunnerHttpError extends Error {constructor(public status:number){super();}}}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:vi.fn()}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:async(userId:string)=>"actor:"+userId}));
vi.mock("@/lib/build/reactPreviewDevelopmentBrowserBoundary",()=>({response:(_id:string,body:unknown,status=200)=>Response.json(body,{status})}));
const previewId="preview_11111111-1111-4111-8111-111111111111";
const command={action:"stop",buildProjectId:"project-a",previewId};
const usage={ok:true,limit:2,pendingStarts:0,otherSessions:0,sessions:[
  {buildProjectId:"project-a",previewId,state:"ready",containerId:"private"},
  {buildProjectId:"foreign",previewId:"preview_22222222-2222-4222-8222-222222222222",state:"ready"},
]};
function req(body:unknown){return new Request("https://example.test/api/build/preview-sessions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});}
beforeEach(()=>{
  vi.resetAllMocks();
  reconcile.mockResolvedValue(true);
  vi.mocked(enforceSameOriginPost).mockReturnValue(true);
  vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValue({userId:"owner"} as never);
  vi.mocked(prisma.buildProject.findMany).mockResolvedValue([{id:"project-a",codeProject:{title:"Project A"}}] as never);
  vi.mocked(prisma.buildProject.findFirst).mockResolvedValue({id:"project-a"} as never);
});
const reconcile=vi.hoisted(()=>vi.fn());
vi.mock("@zoeskoul/platform-server/billing/platformResourceLedger",()=>({reconcileAccountStorage:reconcile}));
describe("owner preview control HTTP",()=>{
  it("persists complete owner measurements only and rejects invalid totals",async()=>{
    const storage={observedAt:Date.now(),bytes:208,pendingBytes:8};
    const sessions=[{...usage.sessions[0],storageBytes:208}];
    vi.mocked(runnerPost).mockResolvedValueOnce({...usage,storage,sessions} as never);
    expect(await (await POST(req({action:"list"}))).json()).toMatchObject({storageMeasured:true,sessions:[{storageBytes:208}]});
    expect(reconcile).toHaveBeenCalledWith(prisma,"owner",{preview:storage,expectedPreviewAt:null});
    vi.mocked(runnerPost).mockResolvedValueOnce({...usage,storage:{...storage,bytes:0},sessions} as never);
    expect((await POST(req({action:"list"}))).status).toBe(503);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
  it("accounts for an archived project without exposing it and fences refresh against a newer hold",async()=>{
    const storage={observedAt:Date.now(),bytes:208,pendingBytes:0};
    vi.mocked(prisma.platformResourceAccount.findUnique).mockResolvedValue({previewObservedAt:new Date(10)} as never);
    vi.mocked(prisma.buildProject.findMany).mockResolvedValue([]);
    vi.mocked(prisma.buildProject.count).mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    vi.mocked(runnerPost).mockResolvedValue({...usage,storage,sessions:[{...usage.sessions[0],storageBytes:208}]} as never);
    const list=async()=>await (await POST(req({action:"list"}))).json();
    expect(await list()).toMatchObject({sessions:[],unavailableSessions:1,storageMeasured:true});
    expect(reconcile).toHaveBeenCalledWith(prisma,"owner",{preview:storage,expectedPreviewAt:10});
    expect(prisma.buildProject.count).toHaveBeenCalledWith({where:{id:{in:["project-a"]},codeProject:{ownerId:"owner"}}});
    expect((await list()).storageMeasured).toBeUndefined();
    expect(reconcile).toHaveBeenCalledTimes(1);
    vi.mocked(runnerPost).mockResolvedValue({...usage,storage:{...storage,bytes:0},sessions:[]} as never);
    reconcile.mockResolvedValueOnce(false);
    expect((await list()).storageMeasured).toBeUndefined();
    expect(reconcile).toHaveBeenLastCalledWith(prisma,"owner",{preview:{...storage,bytes:0},expectedPreviewAt:10});
  });
  it("binds chat controls to this project and an explicit lease only",async()=>{
    expect(parseExplicitPreviewCommand("Please stop preview "+previewId,"project-a")).toBeNull();
    expect(parseExplicitPreviewCommand("Stop preview "+previewId,"project-a")).toEqual(command);
    vi.mocked(runnerPost).mockResolvedValueOnce(usage as never);
    const reply=await explicitPreviewReply("owner","project-a",{action:"list"});
    expect(reply).toContain("Stop preview "+previewId);expect(reply).not.toContain("foreign");
    await expect(explicitPreviewReply("owner","other",{...command,action:"stop"})).rejects.toThrow("PREVIEW_SCOPE_CHANGED");
    expect(runnerPost).toHaveBeenCalledTimes(1);
  });
  it("rejects cross-origin and anonymous requests before contacting runner",async()=>{
    vi.mocked(enforceSameOriginPost).mockReturnValueOnce(false);
    expect((await POST(req(command))).status).toBe(403);
    vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValueOnce({userId:null} as never);
    expect((await POST(req(command))).status).toBe(401);
    expect(runnerPost).not.toHaveBeenCalled();
  });
  it("returns only currently owned project names and no private details",async()=>{
    vi.mocked(runnerPost).mockResolvedValueOnce(usage as never);
    const reply=await POST(req({action:"list"}));
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ok:true,limit:2,pendingStarts:0,otherSessions:0,unavailableSessions:1,sessions:[
      {buildProjectId:"project-a",previewId,state:"ready",title:"Project A"}]});
    expect(prisma.buildProject.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({codeProject:{ownerId:"owner",archivedAt:null}})}));
  });
  it("denies unowned project and rejects actor override",async()=>{
    vi.mocked(prisma.buildProject.findFirst).mockResolvedValueOnce(null as never);
    expect((await POST(req(command))).status).toBe(404);
    expect((await POST(req({...command,actorKey:"foreign"}))).status).toBe(400);
    expect(runnerPost).not.toHaveBeenCalled();
  });
  it("waits for successful Runner receipt before reporting stop",async()=>{
    let finish!:(value:unknown)=>void;
    let called! :()=>void;
    const dispatched=new Promise<void>(resolve=>{called=resolve;});
    vi.mocked(runnerPost).mockImplementationOnce(async()=>{called();return await new Promise<unknown>(resolve=>{finish=resolve;}) as never;});
    let done=false;
    const pending=POST(req(command)).then(res=>{done=true;return res;});
    await dispatched;expect(done).toBe(false);
    finish({ok:true});expect((await pending).status).toBe(200);
    expect(runnerPost).toHaveBeenCalledWith("/build/previews/owner-sessions","actor:owner",command);
  });
});
