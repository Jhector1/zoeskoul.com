import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createOwnedReactPreviewBuildRequestFromSavedSource,createOwnedDetachedReactPreviewSourceFromSavedSource} from "./reactPreviewServer";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {startTrustedReactDevelopmentPreviewAtRunner} from "./reactPreviewRunnerClient";
import {startOwnedReactDevelopmentPreviewFromSavedSource} from "./reactPreviewDevelopmentStart";

vi.mock("server-only",()=>({}));
vi.mock("./reactPreviewServer",()=>({
  ReactPreviewRequestError:class ReactPreviewRequestError extends Error {
    constructor(public code:string,message:string,public status:number){super(message);}
  },
  createOwnedReactPreviewBuildRequestFromSavedSource:vi.fn(),
  createOwnedDetachedReactPreviewSourceFromSavedSource:vi.fn(),
}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:vi.fn()}));
vi.mock("./reactPreviewRunnerClient",()=>({startTrustedReactDevelopmentPreviewAtRunner:vi.fn()}));
const access={userId:"owner-1"} as never;
const req={transport:"detached-media-v1",binaryManifest:[],buildProjectId:"build-project",sourceVersion:4,files:[]};
const preview={previewId:"preview-id",basePath:"/",sourceVersion:4};
beforeEach(()=>{
  vi.resetAllMocks();

  vi.mocked(createOwnedDetachedReactPreviewSourceFromSavedSource).mockResolvedValue({request:req} as never);
  vi.mocked(requireRunnerActorKey).mockResolvedValue(`u:${"a".repeat(64)}`);
  vi.mocked(startTrustedReactDevelopmentPreviewAtRunner).mockResolvedValue(preview as never);
});
afterEach(()=>vi.unstubAllEnvs());
describe("Phase 4D server-only DB-authoritative development start",()=>{
  it.each([[429,"PREVIEW_OWNER_LIMIT"],[429,"PREVIEW_CAPACITY"],[503,"PREVIEW_STORAGE_CAPACITY_REQUIRED"]] as const)(
    "records sanitized Runner status %i and %s",async(status,code)=>{
      const {RunnerHttpError}=await import("@zoeskoul/platform-server/server/runnerClient");
      const info=vi.spyOn(console,"info").mockImplementation(()=>{});
      try {
        const failure=new RunnerHttpError(status,"private details",code);
        vi.mocked(startTrustedReactDevelopmentPreviewAtRunner).mockRejectedValueOnce(failure);
        await expect(startOwnedReactDevelopmentPreviewFromSavedSource({access,buildProjectId:"build-project",sourceVersion:4}))
          .rejects.toBe(failure);
        expect(JSON.parse(info.mock.calls.at(-1)![1])).toMatchObject({failureStatus:status,failureCode:code});
        expect(JSON.stringify(info.mock.calls)).not.toContain("private details");
      } finally { info.mockRestore(); }
    });
  it("starts normally without a rollout flag",async()=>{
    await expect(startOwnedReactDevelopmentPreviewFromSavedSource({access,buildProjectId:"build-project",sourceVersion:4})).resolves.toEqual(preview);
    expect(startTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledTimes(1);
  });
  it("rejects anonymous access",async()=>{
    await expect(startOwnedReactDevelopmentPreviewFromSavedSource({access:{userId:""} as never,
      buildProjectId:"build-project",sourceVersion:4}))
      .rejects.toMatchObject({code:"BUILD_AUTH_REQUIRED",status:401});
    expect(startTrustedReactDevelopmentPreviewAtRunner).not.toHaveBeenCalled();
  });
  it("sends only authoritative saved source and derived actor identity",async()=>{
    await expect(startOwnedReactDevelopmentPreviewFromSavedSource({access,buildProjectId:"build-project",sourceVersion:4}))
      .resolves.toEqual(preview);
    expect(createOwnedDetachedReactPreviewSourceFromSavedSource).toHaveBeenCalledWith({access,
      buildProjectId:"build-project",sourceVersion:4});
    expect(startTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledWith({
      actorKey:`u:${"a".repeat(64)}`,request:req});
  });
  it("submits only the saved descriptor request without a pilot flag",async()=>{
    const manifest={...req,transport:"detached-media-v1",binaryManifest:[]};
    vi.mocked(createOwnedDetachedReactPreviewSourceFromSavedSource).mockResolvedValue({request:manifest,binaryFiles:[{data:"must-not-send"}]} as never);
    const input={access,buildProjectId:"build-project",sourceVersion:4};
    await expect(startOwnedReactDevelopmentPreviewFromSavedSource(input)).resolves.toEqual(preview);
    expect(createOwnedReactPreviewBuildRequestFromSavedSource).not.toHaveBeenCalled();
    expect(startTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledWith({actorKey:`u:${"a".repeat(64)}`,request:manifest});
    vi.mocked(startTrustedReactDevelopmentPreviewAtRunner).mockClear();
    vi.mocked(createOwnedDetachedReactPreviewSourceFromSavedSource).mockRejectedValueOnce(new Error("stale"));
    await expect(startOwnedReactDevelopmentPreviewFromSavedSource(input)).rejects.toThrow("stale");
    expect(startTrustedReactDevelopmentPreviewAtRunner).not.toHaveBeenCalled();
    expect(createOwnedReactPreviewBuildRequestFromSavedSource).not.toHaveBeenCalled();
  });
  it("never submits a stale or unapproved saved source",async()=>{
    vi.mocked(createOwnedDetachedReactPreviewSourceFromSavedSource).mockRejectedValue(new Error("stale"));
    await expect(startOwnedReactDevelopmentPreviewFromSavedSource({access,buildProjectId:"build-project",sourceVersion:3}))
      .rejects.toThrow("stale");
    expect(startTrustedReactDevelopmentPreviewAtRunner).not.toHaveBeenCalled();
  });
});
