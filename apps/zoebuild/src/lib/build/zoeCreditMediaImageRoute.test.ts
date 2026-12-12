import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {MediaPilotError} from "./zoeMediaImagePilot";
const f=vi.hoisted(()=>({mode:vi.fn(),auth:vi.fn(),creditAuth:vi.fn(),startAuth:vi.fn(),sameOrigin:vi.fn(),claim:vi.fn(),creditClaim:vi.fn(),creditFinish:vi.fn(),complete:vi.fn(),generate:vi.fn(),ingest:vi.fn(),update:vi.fn(),paid:vi.fn(),creditPort:vi.fn(),read:vi.fn(),recover:vi.fn(),list:vi.fn(),count:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/billing/v1FeatureAccess",()=>({checkV1Feature:f.paid}));
vi.mock("@/lib/build/zoeMediaPilotHttp",()=>({authorizeMediaPilot:f.auth,authorizeLocalMediaRecovery:f.recover,readMediaPilotBody:(req:Request)=>req.json()}));
vi.mock("@/lib/build/v1LocalCreditMediaAdmission",()=>({localCreditMediaMode:f.mode,authorizeLocalCreditMedia:f.creditAuth,authorizeLocalCreditMediaStart:f.startAuth,creditMediaRouteError:()=>null}));
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:f.sameOrigin}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildMediaGenerationJob:{updateMany:f.update,findMany:f.list,count:f.count}}}));
vi.mock("@zoeskoul/build-application",()=>({ingestPrivateBuildMediaImage:f.ingest,readPrivateBuildMediaImage:f.read}));
vi.mock("@/lib/build/zoeMediaPilotJobStore",()=>({claimMediaPilotJob:f.claim,createCreditMeteredImageJobPort:f.creditPort}));
vi.mock("@/lib/build/cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:()=>({})}));
vi.mock("@/lib/build/privatePngInspector",()=>({privatePngInspector:{}}));
vi.mock("@/lib/build/privateBuildMediaHttp",()=>({requirePrivateMediaReadBudget:vi.fn(),mediaJson:(_id:string,b:unknown,status=200)=>Response.json(b,{status}),handleMediaError:()=>Response.json({ok:false},{status:503})}));
vi.mock("@/lib/build/zoeOpenAiImageGeneration",()=>({ZOE_OPENAI_IMAGE_MODEL:"fixture",createZoeOpenAiImageProvider:()=>({model:"fixture",providerId:"openai",start:f.generate})}));
import {GET,POST} from "../../app/api/build/projects/[buildProjectId]/media/generate/route";
const id="a1234567-1234-4234-8234-123456789abc",assetId="asset_"+id.replaceAll("-","");
const input={requestId:id,kind:"image",prompt:"A house",aspectRatio:"1:1",quality:"low",background:"opaque"};
const actor={userId:"owner",scope:{ownerId:"owner",buildProjectId:"project"},bound:{ownership:{},catalog:{}}};
const job={id,assetId,state:"dispatching"};
const post=()=>POST(new Request("https://test.invalid/api/build/projects/project/media/generate",{method:"POST",body:JSON.stringify(input)}),{params:Promise.resolve({buildProjectId:"project"})});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_MEDIA_PILOT_USAGE_EVIDENCE","0");f.sameOrigin.mockReturnValue(true);f.mode.mockReturnValue(true);f.auth.mockResolvedValue(actor);f.creditAuth.mockResolvedValue(actor);f.paid.mockResolvedValue(null);f.startAuth.mockResolvedValue("free_generation");f.claim.mockResolvedValue({fresh:true,job});f.creditClaim.mockResolvedValue({fresh:true,job});f.creditPort.mockReturnValue({claim:f.creditClaim,completeWithEvidence:f.complete,finish:f.creditFinish});f.complete.mockResolvedValue({...job,state:"completed"});f.generate.mockResolvedValue({state:"completed",media:{mimeType:"image/png",bytes:Uint8Array.of(1)},usage:null});f.update.mockResolvedValue({count:1});f.recover.mockResolvedValue(actor);f.list.mockResolvedValue([{...job,state:"completed"}]);f.count.mockResolvedValue(1);});
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();});
describe("local credit image route",()=>{
  it("lists existing owner jobs independently of the new-generation switch",async()=>{
    f.mode.mockReturnValue(false);
    const response=await GET(new Request("https://test.invalid/media/generate"),{params:Promise.resolve({buildProjectId:"project"})});
    expect(response.status).toBe(200);expect((await response.json()).jobs).toEqual([{id,assetId,state:"completed"}]);
    expect(f.list).toHaveBeenCalledWith(expect.objectContaining({where:{ownerId:"owner",buildProjectId:"project",kind:"image",funding:"credit-metered"}}));
    expect(f.count).not.toHaveBeenCalled();
    expect(f.auth).not.toHaveBeenCalled();expect(f.creditAuth).not.toHaveBeenCalled();expect(f.generate).not.toHaveBeenCalled();
  });
  it("denies cross origin before authorization",async()=>{f.sameOrigin.mockReturnValue(false);expect((await post()).status).toBe(403);expect(f.creditAuth).not.toHaveBeenCalled();expect(f.generate).not.toHaveBeenCalled();});
  it("does not dispatch an unreviewed quote or fall back to operator funds",async()=>{f.creditClaim.mockRejectedValue(new MediaPilotError("MEDIA_BILLING_PRICE_NOT_REVIEWED",503));expect((await post()).status).toBe(503);expect(f.creditPort).toHaveBeenCalledWith(expect.objectContaining({fundingScope:"free_generation",request:input}));expect(f.claim).not.toHaveBeenCalled();expect(f.generate).not.toHaveBeenCalled();});
  it("reuses an existing completed credit job without another provider call",async()=>{
    f.creditClaim.mockResolvedValue({fresh:false,job:{...job,state:"completed"}});
    expect((await post()).status).toBe(200);expect(f.generate).not.toHaveBeenCalled();expect(f.ingest).not.toHaveBeenCalled();expect(f.complete).not.toHaveBeenCalled();
  });
  it("preserves paid capability denial in the shared service",async()=>{
    f.startAuth.mockRejectedValueOnce(new MediaPilotError("BUILDER_V1_FEATURE_NOT_INCLUDED",403));
    expect((await post()).status).toBe(403);expect(f.claim).not.toHaveBeenCalled();expect(f.generate).not.toHaveBeenCalled();
  });
  it("settles using the original provider response after private import",async()=>{expect((await post()).status).toBe(200);expect(f.creditClaim.mock.invocationCallOrder[0]).toBeLessThan(f.generate.mock.invocationCallOrder[0]!);expect(f.ingest.mock.invocationCallOrder[0]).toBeLessThan(f.complete.mock.invocationCallOrder[0]!);expect(f.claim).not.toHaveBeenCalled();expect(f.update).not.toHaveBeenCalled();});
  it("cannot fall back to operator funds even when a retired mode mock is false",async()=>{
    f.mode.mockReturnValue(false);f.startAuth.mockRejectedValue(new MediaPilotError("MEDIA_BILLING_PRICE_NOT_REVIEWED",503));
    expect((await post()).status).toBe(503);expect(f.auth).not.toHaveBeenCalled();expect(f.claim).not.toHaveBeenCalled();expect(f.generate).not.toHaveBeenCalled();
  });
});
