import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { startOwnedReactDevelopmentPreviewFromSavedSource } from
  "@/lib/build/reactPreviewDevelopmentStart";
import { POST } from "./route";
import { RunnerHttpError } from "@zoeskoul/platform-server/server/runnerClient";

vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:vi.fn()}));
vi.mock("@/lib/build/reactPreviewDevelopmentStart",()=>({startOwnedReactDevelopmentPreviewFromSavedSource:vi.fn()}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({RunnerHttpError:class RunnerHttpError extends Error {constructor(public status:number,message:string,public code?:string){super(message);}}}));
vi.mock("@/lib/build/reactPreviewServer",()=>({
  ReactPreviewRequestError:class ReactPreviewRequestError extends Error {
    constructor(public code:string,message:string,public status:number){super(message);}
  },
  parseReactPreviewId:vi.fn((id:string)=>{
    if(!/^preview_[a-f0-9-]{36}$/.test(id))throw new Error("Bad ID");
    return id;
  }),
}));
const id="preview_11111111-1111-4111-8111-111111111111";
const ctx={params:Promise.resolve({buildProjectId:"project-1"})};
const access={userId:"owner-1"};
function req(body:unknown={sourceVersion:9}){
  return new Request("http://localhost/api/build/projects/project-1/preview/development/start",{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
  });
}
beforeEach(()=>{
  vi.resetAllMocks();

  vi.mocked(enforceSameOriginPost).mockReturnValue(true);
  vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValue(access as never);
  vi.mocked(startOwnedReactDevelopmentPreviewFromSavedSource).mockResolvedValue({
    previewId:id,buildProjectId:"project-1",sourceVersion:9,basePath:"secret-not-for-client",port:5173,
  });
});
afterEach(()=>vi.unstubAllEnvs());
describe("Phase 4E1 owner-authenticated development-start HTTP",()=>{
  it("admits normal authenticated start without a rollout flag",async()=>{
    expect((await POST(req(),ctx)).status).toBe(200);
    expect(loadCurrentBuildAccessSnapshot).toHaveBeenCalled();
  });
  it("rejects cross-origin and anonymous requests before starting",async()=>{
    vi.mocked(enforceSameOriginPost).mockReturnValueOnce(false);
    expect((await POST(req(),ctx)).status).toBe(403);
    vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValueOnce({userId:null} as never);
    expect((await POST(req(),ctx)).status).toBe(401);
    expect(startOwnedReactDevelopmentPreviewFromSavedSource).not.toHaveBeenCalled();
  });
  it("refuses browser source and actor overrides",async()=>{
    expect((await POST(req({sourceVersion:9,workspace:{files:[]}}),ctx)).status).toBe(400);
    expect((await POST(req({sourceVersion:9,actorKey:"attacker"}),ctx)).status).toBe(400);
    expect(startOwnedReactDevelopmentPreviewFromSavedSource).not.toHaveBeenCalled();
  });
  it("starts from saved source and never exposes basePath/capability",async()=>{
    const result=await POST(req(),ctx);
    expect(result.status).toBe(200);
    const payload=await result.json();
    expect(payload).toMatchObject({ok:true,previewId:id,sourceVersion:9});
    expect(JSON.stringify(payload)).not.toContain("secret-not-for-client");
    expect(startOwnedReactDevelopmentPreviewFromSavedSource).toHaveBeenCalledWith(expect.objectContaining({
      access,buildProjectId:"project-1",sourceVersion:9,requestId:expect.any(String),
    }));
  });
  it("returns only safe typed capacity details to an authenticated owner",async()=>{
    vi.mocked(startOwnedReactDevelopmentPreviewFromSavedSource).mockRejectedValueOnce(new RunnerHttpError(503,"private path /secrets","RUNNER_DISK_LOW"));
    const result=await POST(req(),ctx);
    expect(result.status).toBe(503);
    const payload=await result.json();
    expect(payload).toMatchObject({ok:false,code:"RUNNER_DISK_LOW"});
    expect(payload.message).toContain("low on disk space");
    expect(JSON.stringify(payload)).not.toContain("/secrets");
  });
  it.each(["PREVIEW_STORAGE_CAPACITY_REQUIRED","PREVIEW_STORAGE_STALE_MEASUREMENT",
    "PREVIEW_STORAGE_INVENTORY_UNAVAILABLE","PREVIEW_WORKSPACE_PERMISSIONS","PREVIEW_DEPENDENCY_INSTALL_FAILED"])(
    "preserves %s without blaming source",async(code)=>{
      vi.mocked(startOwnedReactDevelopmentPreviewFromSavedSource).mockRejectedValueOnce(new RunnerHttpError(503,"private details",code));
      const result=await POST(req(),ctx);
      expect(result.status).toBe(503);
      const payload=await result.json();
      expect(payload).toMatchObject({ok:false,code,requestId:expect.any(String)});
      expect(payload.message).not.toMatch(/private details|saved revision|source code/i);
    });
  it("reports Runner preview slot exhaustion without exposing upstream details",async()=>{
    vi.mocked(startOwnedReactDevelopmentPreviewFromSavedSource).mockRejectedValueOnce(new RunnerHttpError(429,"private details","PREVIEW_CAPACITY"));
    const result=await POST(req(),ctx);
    expect(result.status).toBe(429);
    const payload=await result.json();
    expect(payload).toMatchObject({ok:false,code:"BUILD_PREVIEW_CAPACITY"});
    expect(JSON.stringify(payload)).not.toContain("private details");
  });
  it("gives an authenticated owner explicit preview-stop instructions",async()=>{
    vi.mocked(startOwnedReactDevelopmentPreviewFromSavedSource).mockRejectedValueOnce(new RunnerHttpError(429,"private details","PREVIEW_OWNER_LIMIT"));
    const result=await POST(req(),ctx);
    expect(result.status).toBe(429);
    const payload=await result.json();
    expect(payload).toMatchObject({ok:false,code:"BUILD_PREVIEW_OWNER_LIMIT"});
    expect(payload.message).toContain("Stop preview");
    expect(JSON.stringify(payload)).not.toContain("private details");
  });
  it("reports a user pause without leaking Runner details",async()=>{
    vi.mocked(startOwnedReactDevelopmentPreviewFromSavedSource).mockRejectedValueOnce(new RunnerHttpError(503,"private","PREVIEW_USER_PAUSED"));
    const result=await POST(req(),ctx);
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ok:false,code:"BUILD_PREVIEW_USER_PAUSED"});
  });
  it("fails closed on unexpected upstream preview identity",async()=>{
    vi.mocked(startOwnedReactDevelopmentPreviewFromSavedSource).mockResolvedValueOnce({
      previewId:id,buildProjectId:"another-project",sourceVersion:9,basePath:"secret",port:5173,
    });
    expect((await POST(req(),ctx)).status).toBe(503);
  });
});
