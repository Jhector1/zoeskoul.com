import {afterEach,describe,it,expect,vi} from "vitest";
const f=vi.hoisted(()=>({query:vi.fn(),owner:vi.fn(),poll:vi.fn(),start:vi.fn(),acquire:vi.fn(),read:vi.fn(),finish:vi.fn(),asset:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:f.query}}));
vi.mock("@zoeskoul/build-application",()=>({authorizeBuildMediaOwner:f.owner,readPrivateBuildMedia:f.asset,ingestPrivateBuildMediaVideo:vi.fn()}));
vi.mock("./zoeMediaJobStore",()=>({createCreditMeteredVideoPollPort:()=>({acquirePoll:f.acquire,read:f.read,finishPoll:f.finish})}));
vi.mock("./prismaBuildMediaCatalog",()=>({createPrismaBuildMediaCatalog:()=>({ownership:{},catalog:{}})}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:()=>({})}));
vi.mock("./zoeGeminiVideoGeneration",()=>({ZOE_GEMINI_VIDEO_MODEL:"gemini-omni-1.2-flash",createZoeGeminiVideoProvider:()=>({poll:f.poll,start:f.start})}));
import {advanceDueCreditMeteredZoeVideos} from "./zoeVideoAuthorizedAdvance";
const id="12345678-1234-4234-8234-123456789abc",scope={ownerId:"owner_test",buildProjectId:"project_test"};
const fixture=()=>({...scope,id,kind:"video",state:"pending",funding:"credit-metered",providerId:"gemini",modelId:"gemini-omni-1.2-flash",providerJobId:"v1_fixture",nextPollAt:new Date(Date.now()-1000),pollLeaseUntil:null,assetId:"asset_"+id.replaceAll("-",""),pollAttempts:1,videoAspectRatio:"16:9",videoDurationSeconds:5,videoResolution:"360p"});
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
describe("server-owned funded video recovery",()=>{
 it("polls the existing provider ID without a browser or a new start",async()=>{
  vi.stubEnv("ZOEAI_INTERNAL_URL","http://zoeai:8080");vi.stubEnv("ZOEAI_BUILD_SECRET","e".repeat(64));vi.stubEnv("ZOEAI_VIDEO_ENABLED","1");const job=fixture();f.query.mockResolvedValue([job]);f.owner.mockResolvedValue(scope);f.acquire.mockResolvedValue({job,leaseId:"lease"});f.read.mockResolvedValue(job);f.asset.mockResolvedValue(null);f.poll.mockResolvedValue({state:"pending",providerJobId:job.providerJobId});
  await advanceDueCreditMeteredZoeVideos();expect(f.acquire).toHaveBeenCalledExactlyOnceWith(id);expect(f.poll).toHaveBeenCalledExactlyOnceWith(job.providerJobId);expect(f.finish).toHaveBeenCalledWith({job,leaseId:"lease"},"pending");expect(f.start).not.toHaveBeenCalled();
 });
 it("does not poll a leased job or a project whose owner is no longer authorized",async()=>{
  vi.stubEnv("ZOEAI_INTERNAL_URL","http://zoeai:8080");vi.stubEnv("ZOEAI_BUILD_SECRET","e".repeat(64));vi.stubEnv("ZOEAI_VIDEO_ENABLED","1");const job=fixture();f.query.mockResolvedValue([job]);f.owner.mockRejectedValueOnce(Error("BUILD_MEDIA_ACCESS_DENIED"));await advanceDueCreditMeteredZoeVideos();expect(f.acquire).not.toHaveBeenCalled();
  f.owner.mockResolvedValue(scope);f.acquire.mockResolvedValue(null);f.read.mockResolvedValue(job);await advanceDueCreditMeteredZoeVideos();expect(f.poll).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();
 });
 it("does not scan or dispatch without provider configuration",async()=>{vi.stubEnv("ZOEAI_VIDEO_ENABLED","");await advanceDueCreditMeteredZoeVideos();expect(f.query).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();});
});
