import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {requireOwnedReactPreviewHead} from "@/lib/build/reactPreviewServer";
import {createNativePreviewAdmissionChallenge,NATIVE_PREVIEW_ADMISSION_PATH} from "./reactPreviewApplicationAdmission";
import {nativePreviewApplicationOrigin} from "./reactPreviewApplicationOrigin";
import {issueOwnedDevelopmentPreviewBrowserRead} from "./reactPreviewDevelopmentBrowserRead";
vi.mock("server-only",()=>({}));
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
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_EDITOR_ORIGIN","https://editor.example.com");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://preview-example.net");vi.mocked(requireOwnedReactPreviewHead).mockResolvedValue({sourceVersion:9} as never);vi.mocked(createNativePreviewAdmissionChallenge).mockResolvedValue(token);vi.mocked(requestOwnedFlyOrigin).mockResolvedValue("ready");});
afterEach(()=>vi.unstubAllEnvs());
describe("native browser admission issuance",()=>{
 it("denies anonymous admission before ownership or challenge issuance",async()=>{await expect(issueOwnedDevelopmentPreviewBrowserRead({...input,access:{userId:"",entitlements:[]}})).rejects.toMatchObject({status:401});expect(requireOwnedReactPreviewHead).not.toHaveBeenCalled();expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
 it("binds one challenge to the owned head and exact stable host without putting secrets in URLs",async()=>{const result=await issueOwnedDevelopmentPreviewBrowserRead(input);const origin=nativePreviewApplicationOrigin(input.buildProjectId);expect(result).toEqual({documentUrl:origin+"/",basePath:origin+"/",admissionUrl:origin+NATIVE_PREVIEW_ADMISSION_PATH,challengeToken:token,challengeExpiresInMs:30000});expect(requireOwnedReactPreviewHead).toHaveBeenCalledWith({access:input.access,buildProjectId:input.buildProjectId});expect(createNativePreviewAdmissionChallenge).toHaveBeenCalledWith({userId:input.access.userId,buildProjectId:input.buildProjectId,previewId,sourceVersion:9,applicationHost:new URL(origin).hostname,editorOrigin:"https://editor.example.com",requestedPath:"/"});});
 it.each([0,8,10,NaN])("denies invalid or stale requested revision %s",async(sourceVersion)=>{await expect(issueOwnedDevelopmentPreviewBrowserRead({...input,sourceVersion})).rejects.toMatchObject({status:409});expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
 it("does not mint a Fly challenge until durable origin readiness is verified",async()=>{vi.stubEnv("ZOEBUILD_PREVIEW_ORIGIN_PROVIDER","fly");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://fly.dev");vi.mocked(assertOwnedFlyPreviewOriginReady).mockRejectedValueOnce(Error("not ready"));await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:503});expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();vi.mocked(assertOwnedFlyPreviewOriginReady).mockResolvedValueOnce(undefined);await issueOwnedDevelopmentPreviewBrowserRead(input);expect(assertOwnedFlyPreviewOriginReady).toHaveBeenCalledWith(input.buildProjectId,new URL(nativePreviewApplicationOrigin(input.buildProjectId)).hostname);expect(createNativePreviewAdmissionChallenge).toHaveBeenCalledTimes(1);});
 it("returns pending without issuing a credential while the durable worker provisions",async()=>{vi.stubEnv("ZOEBUILD_PREVIEW_ORIGIN_PROVIDER","fly");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://fly.dev");vi.mocked(requestOwnedFlyOrigin).mockResolvedValueOnce("pending");await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toMatchObject({status:202,code:"BUILD_PREVIEW_ORIGIN_PROVISIONING"});expect(requestOwnedFlyOrigin).toHaveBeenCalledWith(input.buildProjectId,input.access.userId);expect(assertOwnedFlyPreviewOriginReady).not.toHaveBeenCalled();expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
 it("does not mint on ownership failure",async()=>{vi.mocked(requireOwnedReactPreviewHead).mockRejectedValueOnce(Error("ownership denied"));await expect(issueOwnedDevelopmentPreviewBrowserRead(input)).rejects.toThrow("ownership denied");expect(createNativePreviewAdmissionChallenge).not.toHaveBeenCalled();});
});
