import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {VideoJob,VideoDispatchOutcome,VideoPollLease,VideoPollOutcome} from "./zoeVideoJobLifecycle";
import type {VideoFailureCode} from "./zoeVideoFailure";
import type {ZoeMediaProviderResult} from "./zoeMediaGenerationProvider";
import {MediaGenerationError} from "./zoeMediaGeneration";
const f=vi.hoisted(()=>({authorize:vi.fn(),sameOrigin:vi.fn(),budget:vi.fn(),claim:vi.fn(),read:vi.fn(),saveDispatch:vi.fn(),acquirePoll:vi.fn(),finishPoll:vi.fn(),start:vi.fn(),poll:vi.fn(),readAsset:vi.fn(),readImage:vi.fn(),ingest:vi.fn(),list:vi.fn(),findJob:vi.fn(),recover:vi.fn(),inspect:vi.fn(),creditMode:vi.fn(),creditAuthorize:vi.fn(),creditStart:vi.fn(),creditPort:vi.fn(),creditPollPort:vi.fn(),creditError:vi.fn()}));
vi.mock("@/lib/build/zoeMediaHttp",()=>({authorizeLocalMediaRecovery:f.recover,readMediaRequestBody:(req:Request)=>req.json()}));
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:f.sameOrigin}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildMediaGenerationJob:{findMany:f.list,findFirst:f.findJob}}}));
vi.mock("@zoeskoul/build-application",async(importOriginal)=>({
  ZOEBUILD_MEDIA_LIMITS:(await importOriginal<typeof import("@zoeskoul/build-application")>()).ZOEBUILD_MEDIA_LIMITS,
  readPrivateBuildMedia:f.readAsset,readPrivateBuildMediaImage:f.readImage,ingestPrivateBuildMediaVideo:f.ingest}));
vi.mock("@/lib/build/cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:()=>({})}));
vi.mock("@/lib/build/privateBuildMediaHttp",()=>({requirePrivateMediaReadBudget:f.budget,mediaJson:(_id:string,b:unknown,status=200)=>Response.json(b,{status}),handleMediaError:()=>Response.json({ok:false},{status:503})}));
vi.mock("@/lib/build/zoeGeminiVideoGeneration",()=>({ZOE_GEMINI_VIDEO_MODEL:"fixture",createZoeGeminiVideoProvider:()=>({start:f.start,poll:f.poll})}));
vi.mock("@/lib/build/zoeMediaJobStore",()=>({createCreditMeteredVideoJobPort:f.creditPort,createCreditMeteredVideoPollPort:f.creditPollPort}));
vi.mock("@/lib/build/v1LocalCreditMediaAdmission",()=>({localCreditMediaMode:f.creditMode,authorizeLocalCreditMedia:f.creditAuthorize,authorizeLocalCreditMediaStart:f.creditStart,creditMediaRouteError:f.creditError}));
vi.mock("@/lib/build/privateMp4Inspector",()=>({inspectPrivateMp4:f.inspect}));
import {GET,POST} from "../../app/api/build/projects/[buildProjectId]/media/video/route";
const id="a1234567-1234-4234-8234-123456789abc",assetId="asset_"+id.replaceAll("-","");
const job:VideoJob={id,assetId,state:"dispatching",providerJobId:null,videoAspectRatio:"16:9",videoDurationSeconds:5,videoResolution:"720p",pollAttempts:0};
const pending={...job,state:"pending",providerJobId:"v1_fixture",pollAttempts:1};
const input={requestId:id,kind:"video",prompt:"A house",aspectRatio:"16:9",durationSeconds:5,resolution:"720p"};
const ctx={params:Promise.resolve({buildProjectId:"project_test"})};
const base="https://test.invalid/api/build/projects/project_test/media/video";
const post=(value:unknown)=>POST(new Request(base,{method:"POST",body:JSON.stringify(value),headers:{"Content-Type":"application/json"}}),ctx);
const get=(query="")=>GET(new Request(base+query),ctx);
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv("ZOEBUILD_VIDEO_PILOT_360P","0");f.creditMode.mockReturnValue(false);f.creditAuthorize.mockImplementation((...args:unknown[])=>f.authorize(...args));f.creditStart.mockResolvedValue({fundingScope:"free_generation"});f.creditPort.mockReturnValue(f);f.creditPollPort.mockReturnValue(f);f.sameOrigin.mockReturnValue(true);f.authorize.mockResolvedValue({scope:{ownerId:"owner_test",buildProjectId:"project_test"},userId:"owner_test",bound:{ownership:{},catalog:{}}});
  f.claim.mockResolvedValue({fresh:true,job});f.read.mockResolvedValue(pending);f.list.mockResolvedValue([pending]);f.findJob.mockResolvedValue({...pending,funding:"credit-metered"});f.recover.mockImplementation((...args:unknown[])=>f.authorize(...args));vi.stubEnv("ZOEAI_INTERNAL_URL","http://zoeai:8080");vi.stubEnv("ZOEAI_BUILD_SECRET","e".repeat(64));vi.stubEnv("ZOEAI_VIDEO_ENABLED","1");
  f.saveDispatch.mockImplementation(async(j:VideoJob,o:VideoDispatchOutcome)=>({...j,...o}));f.acquirePoll.mockResolvedValue({job:pending,leaseId:"lease"});
  f.finishPoll.mockImplementation(async(l:VideoPollLease,o:VideoPollOutcome,failureCode?:VideoFailureCode)=>({...l.job,state:o==="retry"?"pending":o,failureCode}));
  f.start.mockResolvedValue({state:"pending",providerJobId:"v1_fixture"} satisfies ZoeMediaProviderResult);
  f.poll.mockResolvedValue({state:"completed",media:{mimeType:"video/mp4",bytes:Uint8Array.of(1)},usage:null} satisfies ZoeMediaProviderResult);
  f.readAsset.mockResolvedValue(null);f.inspect.mockReturnValue({mimeType:"video/mp4",width:1280,height:720,durationMs:5000});
});
afterEach(()=>vi.unstubAllEnvs());
describe("private video generation route",()=>{
  it("denies cross-origin starts and polls before any other work",async()=>{f.sameOrigin.mockReturnValue(false);for(const body of [input,{kind:"poll",jobId:id}])expect((await post(body)).status).toBe(403);expect(f.authorize).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();expect(f.poll).not.toHaveBeenCalled();});
  it("denies unauthorized owners before dispatch or retrieval",async()=>{f.authorize.mockRejectedValue(new MediaGenerationError("MEDIA_GENERATION_DISABLED",404));expect((await post(input)).status).toBe(404);expect((await get()).status).toBe(404);expect(f.claim).not.toHaveBeenCalled();expect(f.list).not.toHaveBeenCalled();});
  it("keeps GET status and list read-only and redacts provider identity",async()=>{expect(await (await get()).json()).toEqual({ok:true,jobs:[{id,state:"pending"}]});expect(await (await get("?jobId="+id)).json()).toEqual({ok:true,job:{id,state:"pending"}});expect(f.poll).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();});
  it("dispatches only after claim, then returns pending receipt",async()=>{const response=await post(input);expect(response.status).toBe(202);expect(await response.json()).toEqual({ok:true,job:{id,state:"pending"}});expect(f.claim.mock.invocationCallOrder[0]).toBeLessThan(f.start.mock.invocationCallOrder[0]!);expect(f.poll).not.toHaveBeenCalled();});
  it("applies the same reviewed-price admission to lower resolution",async()=>{
    f.claim.mockRejectedValue(new MediaGenerationError("MEDIA_BILLING_PRICE_NOT_REVIEWED",503));
    expect((await post({...input,resolution:"360p"})).status).toBe(503);
    expect(f.creditPort).toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();
  });
  it("uses the credit port and never falls back to the operator claim when pricing refuses",async()=>{
    f.creditMode.mockReturnValue(true);f.claim.mockRejectedValue(new MediaGenerationError("MEDIA_BILLING_PRICE_NOT_REVIEWED",503));
    const response=await post({...input,resolution:"360p"});
    expect(response.status).toBe(503);expect(f.creditStart).toHaveBeenCalledWith(expect.anything(),"video");
    expect(f.creditPort).toHaveBeenCalledWith(expect.objectContaining({fundingScope:"free_generation",request:expect.objectContaining({resolution:"360p"})}));
    expect(f.claim).toHaveBeenCalledTimes(1);expect(f.start).not.toHaveBeenCalled();
  });
  it("denies credit starts without a fallback and keeps recovery separate from admission",async()=>{
    f.creditMode.mockReturnValue(true);f.creditStart.mockRejectedValue(new MediaGenerationError("BUILDER_V1_FEATURE_NOT_INCLUDED",403));
    expect((await post(input)).status).toBe(403);expect(f.claim).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();
    expect((await get("?jobId="+id)).status).toBe(200);expect(f.recover).toHaveBeenCalled();expect(f.creditPollPort).not.toHaveBeenCalled();
    expect(f.creditStart).toHaveBeenCalledTimes(1);
  });
  it("uses persisted credit funding when the current start switch is off",async()=>{
    f.creditMode.mockReturnValue(false);f.findJob.mockResolvedValue({...pending,funding:"credit-metered"});
    f.acquirePoll.mockResolvedValue(null);
    expect((await post({kind:"poll",jobId:id})).status).toBe(202);
    expect(f.creditPollPort).toHaveBeenCalled();expect(f.creditStart).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();
    expect(f.findJob).toHaveBeenCalledWith({where:expect.objectContaining({id,ownerId:"owner_test",buildProjectId:"project_test",kind:"video",providerId:"gemini",modelId:"fixture",funding:"credit-metered"})});
  });
  it("rejects retired operator funding rather than polling it",async()=>{
    f.creditMode.mockReturnValue(true);f.findJob.mockResolvedValue({...pending,funding:"operator-pilot"});f.acquirePoll.mockResolvedValue(null);
    expect((await post({kind:"poll",jobId:id})).status).toBe(404);expect(f.creditPollPort).not.toHaveBeenCalled();expect(f.creditAuthorize).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();
  });
  it("does not poll an absent job or require provider keys for read-only recovery",async()=>{
    f.findJob.mockResolvedValue(null);expect((await post({kind:"poll",jobId:id})).status).toBe(404);expect(f.poll).not.toHaveBeenCalled();
    vi.stubEnv("ZOEAI_VIDEO_ENABLED","");f.findJob.mockResolvedValue({...pending,funding:"credit-metered"});
    expect((await get("?jobId="+id)).status).toBe(200);expect((await post({kind:"poll",jobId:id})).status).toBe(503);expect(f.acquirePoll).not.toHaveBeenCalled();
  });
  it("returns the claim-level daily reset without starting or polling a provider",async()=>{
    const retryAt="2026-11-29T00:00:00.000Z";
    f.claim.mockRejectedValue(new MediaGenerationError("MEDIA_VIDEO_DAILY_LIMIT",429,retryAt));
    const response=await post(input);
    expect(response.status).toBe(429);expect(await response.json()).toEqual({ok:false,code:"MEDIA_VIDEO_DAILY_LIMIT",retryAt});
    expect(f.start).not.toHaveBeenCalled();expect(f.poll).not.toHaveBeenCalled();
  });
  it("does not redispatch an existing request",async()=>{f.claim.mockResolvedValue({fresh:false,job:pending});expect((await post(input)).status).toBe(202);expect(f.start).not.toHaveBeenCalled();});
  it("rejects provider-controlled input and invalid references before claim",async()=>{expect((await post({...input,providerJobId:"v1_other"})).status).toBe(400);f.readImage.mockResolvedValue(null);expect((await post({...input,referenceAssetId:assetId})).status).toBe(400);expect(f.claim).not.toHaveBeenCalled();});
  it("polls the exact persisted provider ID and commits before completion",async()=>{const response=await post({kind:"poll",jobId:id});expect(await response.json()).toEqual({ok:true,job:{id,state:"completed",assetId}});expect(f.start).not.toHaveBeenCalled();expect(f.claim).not.toHaveBeenCalled();expect(f.poll).toHaveBeenCalledWith("v1_fixture");expect(f.ingest.mock.invocationCallOrder[0]).toBeLessThan(f.finishPoll.mock.invocationCallOrder[0]!);});
  it("recovers an already stored asset using provider evidence, without redispatch",async()=>{f.readAsset.mockResolvedValue({asset:{providerId:"gemini",modelId:"fixture"},bytes:Uint8Array.of(1)});expect((await (await post({kind:"poll",jobId:id})).json()).job.state).toBe("completed");expect(f.poll).toHaveBeenCalledWith("v1_fixture");expect(f.start).not.toHaveBeenCalled();expect(f.ingest).toHaveBeenCalledTimes(1);});
  it("does not accept mismatched video orientation or duration",async()=>{f.inspect.mockReturnValue({mimeType:"video/mp4",width:720,height:1280,durationMs:5000});expect((await (await post({kind:"poll",jobId:id})).json()).job.state).toBe("uncertain");expect(f.ingest).not.toHaveBeenCalled();});
  it("returns only normalized failure on a terminal provider poll",async()=>{
    f.poll.mockResolvedValue({state:"failed",reason:"resource_exhausted",providerJobId:"v1_fixture"} satisfies ZoeMediaProviderResult);
    expect(await (await post({kind:"poll",jobId:id})).json()).toEqual({ok:true,job:{id,state:"failed",failureCode:"resource_exhausted"}});
    expect(f.finishPoll).toHaveBeenCalledWith(expect.anything(),"failed","resource_exhausted");expect(f.start).not.toHaveBeenCalled();expect(f.ingest).not.toHaveBeenCalled();
  });
  it("does not poll if the durable lease is unavailable",async()=>{f.acquirePoll.mockResolvedValue(null);expect((await post({kind:"poll",jobId:id})).status).toBe(202);expect(f.poll).not.toHaveBeenCalled();expect(f.ingest).not.toHaveBeenCalled();});
});
