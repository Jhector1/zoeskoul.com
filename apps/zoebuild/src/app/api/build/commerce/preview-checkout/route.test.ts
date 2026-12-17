import {beforeEach,describe,expect,it,vi} from "vitest";
import {POST} from "./route";
import {readNativeCheckoutReceipt} from "@/lib/commerce/nativePreviewCheckoutReceipt";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {requireOwnedReactPreviewHead} from "@/lib/build/reactPreviewServer";
import {checkDurablePreviewGrant} from "@/lib/build/reactPreviewDevelopmentDurableGrant";
import {nativePreviewApplicationOrigin} from "@/lib/build/reactPreviewApplicationOrigin";
vi.mock("server-only",()=>({}));
vi.mock("@/lib/commerce/nativePreviewCheckoutReceipt",()=>({readNativeCheckoutReceipt:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:vi.fn()}));
vi.mock("@/lib/build/reactPreviewServer",()=>({requireOwnedReactPreviewHead:vi.fn()}));
vi.mock("@/lib/build/reactPreviewDevelopmentDurableGrant",()=>({checkDurablePreviewGrant:vi.fn()}));
vi.mock("@/lib/build/reactPreviewApplicationOrigin",()=>({resolveNativePreviewOriginConfig:()=>({editorOrigin:"https://editor.test"}),nativePreviewApplicationOrigin:vi.fn()}));
vi.mock("@/lib/commerce/nativePreviewCommerce",()=>({nativeCommerceResponse:(status:number,body:unknown)=>Response.json(body,{status})}));
const origin="https://p-me-ca978112ca.preview.test",intent="a".repeat(32),url="https://shop.myshopify.com/checkouts/private";
function request(body:unknown={intent,applicationOrigin:origin,ticket:"sealed"},headers:Record<string,string>={}){return new Request("https://editor.test/api/build/commerce/preview-checkout",{method:"POST",headers:{origin:"https://editor.test","sec-fetch-site":"same-origin","content-type":"application/json",...headers},body:JSON.stringify(body)});}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(readNativeCheckoutReceipt).mockReturnValue({userId:"owner",buildProjectId:"project",previewId:"preview_123e4567-e89b-42d3-a456-426614174000",sourceVersion:4,applicationOrigin:origin,intent,grantToken:"secret",expiresAt:Date.now()+10000,url});vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValue({userId:"owner"} as never);vi.mocked(requireOwnedReactPreviewHead).mockResolvedValue({sourceVersion:4,commerceEnabled:true});vi.mocked(nativePreviewApplicationOrigin).mockReturnValue(origin);});
describe("authenticated checkout navigation redemption",()=>{
 it("returns only the sealed URL after current authority and grant checks",async()=>{const r=await POST(request());expect(r.status).toBe(200);expect(await r.json()).toEqual({ok:true,url});expect(checkDurablePreviewGrant).toHaveBeenCalledTimes(1);});
 it("rejects another origin, extra URL, wrong intent, wrong owner, stale source or revoked grant",async()=>{expect((await POST(request(undefined,{origin:"https://evil.test"}))).status).toBe(403);expect((await POST(request({intent,applicationOrigin:origin,ticket:"sealed",url}))).status).toBe(400);expect((await POST(request({intent:"bad",applicationOrigin:origin,ticket:"sealed"}))).status).toBe(403);vi.mocked(loadCurrentBuildAccessSnapshot).mockResolvedValueOnce({userId:"other"} as never);expect((await POST(request())).status).toBe(403);vi.mocked(requireOwnedReactPreviewHead).mockResolvedValueOnce({sourceVersion:5,commerceEnabled:true});expect((await POST(request())).status).toBe(409);vi.mocked(checkDurablePreviewGrant).mockRejectedValueOnce(Error("revoked"));expect((await POST(request())).status).toBe(403);});
});
