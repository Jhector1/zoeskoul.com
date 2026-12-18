import {beforeEach,describe,expect,it,vi} from "vitest";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {issueOwnedDevelopmentPreviewBrowserRead} from "@/lib/build/reactPreviewDevelopmentBrowserRead";
import {POST} from "./route";
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:vi.fn()}));
vi.mock("@/lib/build/reactPreviewServer",()=>({parseReactPreviewId:(v:string)=>v}));
vi.mock("@/lib/build/reactPreviewDevelopmentBrowserRead",()=>({issueOwnedDevelopmentPreviewBrowserRead:vi.fn()}));
vi.mock("@/lib/build/reactPreviewApplicationOrigin",()=>({nativePreviewApplicationOrigin:()=>"https://p-aa-aaaaaaaaaa.preview.test"}));
const ctx={params:Promise.resolve({buildProjectId:"project_1",previewId:"preview_11111111-1111-4111-8111-111111111111"})};
const root="https://p-aa-aaaaaaaaaa.preview.test/",token="dpa1."+"a".repeat(43);
const req=(body="sourceVersion=2&path=%2Fproducts")=>new Request("https://editor.example.com/api/preview/open",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body});
beforeEach(()=>{vi.resetAllMocks();vi.mocked(enforceSameOriginPost).mockReturnValue(true);vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValue({userId:"owner_1"} as never);vi.mocked(issueOwnedDevelopmentPreviewBrowserRead).mockResolvedValue({documentUrl:root,basePath:root,admissionUrl:root+".well-known/zoebuild/admit",challengeToken:token,challengeExpiresInMs:30000});});
describe("open saved development preview in a separate tab",()=>{
 it("uses canonical same-origin, owner and revision-bound admission",async()=>{const request=req();const result=await POST(request,ctx);expect(result.status).toBe(200);expect(loadCurrentBuildAccessSnapshot).toHaveBeenCalledWith(request,{requireAuthority:true});expect(issueOwnedDevelopmentPreviewBrowserRead).toHaveBeenCalledWith(expect.objectContaining({buildProjectId:"project_1",sourceVersion:2,requestedPath:"/products"}));expect(await result.text()).toContain(`name="challenge" value="${token}"`);});
 it("denies cross-origin, anonymous and invalid route without minting a challenge",async()=>{vi.mocked(enforceSameOriginPost).mockReturnValueOnce(false);expect((await POST(req(),ctx)).status).toBe(403);vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValueOnce({userId:null} as never);expect((await POST(req(),ctx)).status).toBe(401);expect((await POST(req("sourceVersion=2&path=%2F%2Fevil.test"),ctx)).status).toBe(400);expect(issueOwnedDevelopmentPreviewBrowserRead).not.toHaveBeenCalled();});
 it("refuses an unexpected returned origin",async()=>{vi.mocked(issueOwnedDevelopmentPreviewBrowserRead).mockResolvedValueOnce({documentUrl:"https://evil.test/",basePath:"https://evil.test/",admissionUrl:"https://evil.test/.well-known/zoebuild/admit",challengeToken:token,challengeExpiresInMs:30000});expect((await POST(req(),ctx)).status).toBe(503);});
});
