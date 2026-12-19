import {beforeEach,describe,expect,it,vi} from "vitest";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {runnerPost} from "@zoeskoul/platform-server/server/runnerClient";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {POST} from "./route";
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:vi.fn()}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({runnerPost:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:vi.fn()}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:async(userId:string)=>"actor:"+userId}));
const context={params:Promise.resolve({buildProjectId:"project-a"})};
const body={requestId:"11111111-1111-4111-8111-111111111111",sourceVersion:1};
const req=()=>new Request("https://example.test/progress",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
beforeEach(()=>{
  vi.resetAllMocks();vi.mocked(enforceSameOriginPost).mockReturnValue(true);
  vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValue({userId:"owner"} as never);
});
describe("preview progress HTTP",()=>{
  it("treats a missing scoped observation as pending without inventing progress",async()=>{
    vi.mocked(runnerPost).mockResolvedValueOnce({ok:true,percent:null} as never);
    const result=await POST(req(),context);
    expect(result.status).toBe(202);
    expect(await result.json()).toEqual({ok:true,percent:null});
    expect(runnerPost).toHaveBeenCalledWith("/build/previews/development/progress","actor:owner",{...body,buildProjectId:"project-a"},expect.objectContaining({signal:expect.any(AbortSignal)}));
  });
  it("preserves observed evidence and distinguishes transport failure",async()=>{
    vi.mocked(runnerPost).mockResolvedValueOnce({ok:true,percent:35} as never);
    const result=await POST(req(),context);
    expect(result.status).toBe(200);expect(await result.json()).toEqual({ok:true,percent:35});
    vi.mocked(runnerPost).mockRejectedValueOnce(new Error("unavailable"));expect((await POST(req(),context)).status).toBe(503);
  });
  it("does not call the runner without same-origin authenticated access",async()=>{
    vi.mocked(enforceSameOriginPost).mockReturnValueOnce(false);expect((await POST(req(),context)).status).toBe(403);
    vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValueOnce({userId:null} as never);expect((await POST(req(),context)).status).toBe(401);
    expect(runnerPost).not.toHaveBeenCalled();
  });
});
