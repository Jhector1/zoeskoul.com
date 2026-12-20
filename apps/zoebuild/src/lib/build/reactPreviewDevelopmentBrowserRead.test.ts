import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {RunnerHttpError} from "@zoeskoul/platform-server/server/runnerClient";
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({RunnerHttpError:class extends Error{constructor(public status:number,message:string,public code:string){super(message);}}}));
import {requireOwnedReactPreviewHead} from "@/lib/build/reactPreviewServer";
import {createNativePreviewAdmissionChallenge,NATIVE_PREVIEW_ADMISSION_PATH} from "./reactPreviewApplicationAdmission";
import {nativePreviewApplicationOrigin} from "./reactPreviewApplicationOrigin";
import {issueOwnedDevelopmentPreviewBrowserRead} from "./reactPreviewDevelopmentBrowserRead";
vi.mock("server-only",()=>({}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:vi.fn()}));
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
vi.mock("./reactPreviewRunnerClient",()=>({proxyNativeDevelopmentApplicationAtRunner:vi.fn()}));
import {proxyNativeDevelopmentApplicationAtRunner} from "./reactPreviewRunnerClient";
vi.mock("./reactPreviewPagesProvision",()=>({requestOwnedPagesOrigin:vi.fn(),assertOwnedPagesPreviewOriginReady:vi.fn()}));
import {requestOwnedPagesOrigin,assertOwnedPagesPreviewOriginReady} from "./reactPreviewPagesProvision";
vi.mock("./reactPreviewFlyOriginAuthority",()=>({assertOwnedFlyPreviewOriginReady:vi.fn()}));
import {assertOwnedFlyPreviewOriginReady} from "./reactPreviewFlyOriginAuthority";
vi.mock("./reactPreviewFlyProvision",()=>({requestOwnedFlyOrigin:vi.fn()}));
import {requestOwnedFlyOrigin} from "./reactPreviewFlyProvision";
vi.mock("@/lib/build/reactPreviewServer",()=>({ReactPreviewRequestError:class extends Error {
 constructor(public code:string,message:string,public status:number){super(message);}},requireOwnedReactPreviewHead:vi.fn()}));
vi.mock("./reactPreviewApplicationAdmission",()=>({createNativePreviewAdmissionChallenge:vi.fn(),NATIVE_PREVIEW_ADMISSION_PATH:"/.well-known/zoebuild/admit"}));
const previewId="preview_11111111-1111-4111-8111-111111111111";
const input={buildProjectId:"project_1",previewId,sourceVersion:9,access:{userId:"owner_1",entitlements:[]}};
const token="dpa1."+"a".repeat(43);
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_EDITOR_ORIGIN","https://editor.example.com");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://preview-example.net");vi.mocked(requireOwnedReactPreviewHead).mockResolvedValue({sourceVersion:9} as never);vi.mocked(requireRunnerActorKey).mockResolvedValue("u:"+"a".repeat(64));vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValue({sourceVersion:9,response:{status:200,headers:{},bodyBase64:"",setCookies:[]}} as never);vi.mocked(createNativePreviewAdmissionChallenge).mockResolvedValue(token);vi.mocked(requestOwnedFlyOrigin).mockResolvedValue("ready");});
afterEach(()=>vi.unstubAllEnvs());
describe("native browser admission issuance",()=>{
 it("denies anonymous admission before ownership or challenge issuance",async()=>{await expect(issueOwnedDevelopmentPreviewBrowserRead({...input,access:{userId:"",entitlements:[]}})).rejects.toMatchObject({status:401});expect(requireOwnedReactPreviewHead).not.toHaveBeenCalled();expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
 it("binds one challenge to the owned, HTTP-ready head and exact stable host without putting secrets in URLs",async()=>{const result=await issueOwnedDevelopmentPreviewBrowserRead(input);const origin=nativePreviewApplicationOrigin(input.buildProjectId);expect(result).toEqual({documentUrl:origin+"/",basePath:origin+"/",admissionUrl:origin+NATIVE_PREVIEW_ADMISSION_PATH,challengeToken:token,challengeExpiresInMs:30000});expect(requireOwnedReactPreviewHead).toHaveBeenCalledWith({access:input.access,buildProjectId:input.buildProjectId});expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledWith(expect.objectContaining({actorKey:"u:"+"a".repeat(64),previewId,buildProjectId:input.buildProjectId,sourceVersion:9,request:expect.objectContaining({method:"HEAD",path:"/",host:new URL(origin).hostname,origin})}));expect(createNativePreviewAdmissionChallenge).toHaveBeenCalledWith({userId:input.access.userId,buildProjectId:input.buildProjectId,previewId,sourceVersion:9,applicationHost:new URL(origin).hostname,editorOrigin:"https://editor.example.com",requestedPath:"/"});});
 it("binds standalone admission to the requested internal route and rejects reserved or external routes",async()=>{
  await issueOwnedDevelopmentPreviewBrowserRead({...input,requestedPath:"/products"});
  expect(createNativePreviewAdmissionChallenge).toHaveBeenCalledWith(expect.objectContaining({requestedPath:"/products"}));
  for(const requestedPath of ["//external.test","/../admin","/_zoebuild/internal","/products?secret=x","https://external.test/"])
    await expect(issueOwnedDevelopmentPreviewBrowserRead({...input,requestedPath})).rejects.toMatchObject({status:400});
  expect(createNativePreviewAdmissionChallenge).toHaveBeenCalledTimes(1);
 });
 it.each([0,8,10,NaN])("denies invalid or stale requested revision %s",async(sourceVersion)=>{await expect(issueOwnedDevelopmentPreviewBrowserRead({...input,sourceVersion})).rejects.toMatchObject({status:409});expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
 it("does not mint a Fly challenge until durable origin readiness is verified",async()=>{vi.stubEnv("ZOEBUILD_PREVIEW_ORIGIN_PROVIDER","fly");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://fly.dev");vi.mocked(assertOwnedFlyPreviewOriginReady).mockRejectedValueOnce(Error("not ready"));await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:503});expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();vi.mocked(assertOwnedFlyPreviewOriginReady).mockResolvedValueOnce(undefined);await issueOwnedDevelopmentPreviewBrowserRead(input);expect(assertOwnedFlyPreviewOriginReady).toHaveBeenCalledWith(input.buildProjectId,new URL(nativePreviewApplicationOrigin(input.buildProjectId)).hostname);expect(createNativePreviewAdmissionChallenge).toHaveBeenCalledTimes(1);});
 it("returns pending without issuing a credential while the durable worker provisions",async()=>{vi.stubEnv("ZOEBUILD_PREVIEW_ORIGIN_PROVIDER","fly");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://fly.dev");vi.mocked(requestOwnedFlyOrigin).mockResolvedValueOnce("pending");await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:202,code:"BUILD_PREVIEW_ORIGIN_PROVISIONING"});expect(requestOwnedFlyOrigin).toHaveBeenCalledWith(input.buildProjectId,input.access.userId);expect(assertOwnedFlyPreviewOriginReady).not.toHaveBeenCalled();expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
 it("reports exhausted Fly capacity without issuing a credential or probing Runner",async()=>{vi.stubEnv("ZOEBUILD_PREVIEW_ORIGIN_PROVIDER","fly");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://fly.dev");vi.mocked(requestOwnedFlyOrigin).mockResolvedValueOnce("capacity");await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:503,code:"FLY_PREVIEW_CAPACITY_FULL"});expect(assertOwnedFlyPreviewOriginReady).not.toHaveBeenCalled();expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
 it("provisions Pages through the owned worker journal before minting the native challenge",async()=>{
  vi.stubEnv("ZOEBUILD_PREVIEW_ORIGIN_PROVIDER","cloudflare-pages");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://pages.dev");vi.stubEnv("NODE_ENV","production");
  vi.mocked(requestOwnedPagesOrigin).mockResolvedValueOnce("pending").mockResolvedValueOnce("capacity").mockResolvedValueOnce("ready");
  await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:202,code:"BUILD_PREVIEW_ORIGIN_PROVISIONING"});
  await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:503,code:"BUILD_PREVIEW_ORIGIN_CAPACITY"});
  expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();
  const result=await issueOwnedDevelopmentPreviewBrowserRead(input);expect(new URL(result.documentUrl).hostname).toMatch(/\.pages\.dev$/);
  expect(assertOwnedPagesPreviewOriginReady).toHaveBeenCalledTimes(1);expect(requestOwnedFlyOrigin).not.toHaveBeenCalled();expect(createNativePreviewAdmissionChallenge).toHaveBeenCalledTimes(1);
 });
 it("does not mint on ownership failure",async()=>{vi.mocked(requireOwnedReactPreviewHead).mockRejectedValueOnce(Error("ownership denied"));await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toThrow("ownership denied");expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
 it("preserves only the trusted stale-route class for bounded readmission",async()=>{
  vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockRejectedValueOnce(new RunnerHttpError(410,"private runner details","PREVIEW_ROUTE_STALE"));
  await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:404,code:"BUILD_PREVIEW_NOT_FOUND"});
  vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockRejectedValueOnce(new RunnerHttpError(404,"private runner details","NOT_FOUND"));
  await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:503,code:"BUILD_PREVIEW_UNAVAILABLE"});
  expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();
 });
 it("does not mint a challenge for a stale route or unhealthy runtime",async()=>{vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockRejectedValueOnce(Error("stale lease"));await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:503,code:"BUILD_PREVIEW_UNAVAILABLE"});expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValueOnce({sourceVersion:9,response:{status:503,headers:{},bodyBase64:"",setCookies:[]}} as never);await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:503});expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
});
