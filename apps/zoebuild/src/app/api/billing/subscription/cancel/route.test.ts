import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({auth:vi.fn(),cancel:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.auth}));
vi.mock("@/lib/billing/platformStripeProvider",()=>({cancelBuilderSubscriptionImmediately:m.cancel}));
import {POST} from "../../../../../../../payment/canonical/zoebuild/billing/subscription/cancel";
const binding="a".repeat(64);const body={binding,confirm:true};
const req=(value:unknown=body,origin="https://zoebuild.test")=>new Request("https://zoebuild.test/api/billing/subscription/cancel",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(value)});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("NEXT_PUBLIC_ZOEBUILD_ORIGIN","https://zoebuild.test");m.auth.mockResolvedValue({userId:"self"});m.cancel.mockResolvedValue({kind:"awaiting_webhook"});});
afterEach(()=>vi.unstubAllEnvs());
describe("authenticated immediate cancellation",()=>{
 it("rejects foreign origins",async()=>{expect((await POST(req(body,"https://evil.test"))).status).toBe(403);expect(m.auth).not.toHaveBeenCalled();});
 it("requires live authority and denies delegated support",async()=>{m.auth.mockResolvedValueOnce({userId:null}).mockResolvedValueOnce({userId:"self",supportActor:{userId:"admin"}}).mockRejectedValueOnce(Error("unavailable"));expect((await POST(req())).status).toBe(401);expect((await POST(req())).status).toBe(403);expect((await POST(req())).status).toBe(503);expect(m.cancel).not.toHaveBeenCalled();expect(m.auth).toHaveBeenCalledWith(expect.any(Request),{requireAuthority:true});});
 it("refuses injected subscription/customer IDs and unconfirmed cancellation",async()=>{for(const value of [{...body,subscriptionId:"sub_other"},{...body,userId:"other"},{...body,confirm:false},{binding:"bad",confirm:true}])expect((await POST(req(value))).status).toBe(400);expect(m.cancel).not.toHaveBeenCalled();});
 it("binds cancellation to the authenticated account and returns pending",async()=>{const result=await POST(req());expect(result.status).toBe(202);expect(result.headers.get("cache-control")).toBe("no-store");expect(await result.json()).toEqual({kind:"awaiting_webhook"});expect(m.cancel).toHaveBeenCalledExactlyOnceWith("self",binding);});
 it("returns an uncertain outcome without replay",async()=>{m.cancel.mockRejectedValue(Error("network"));const result=await POST(req());expect(result.status).toBe(409);expect(await result.json()).toEqual({code:"BUILDER_CANCEL_CHECK_STATUS_NO_RETRY"});expect(m.cancel).toHaveBeenCalledTimes(1);});
});
