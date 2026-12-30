import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({auth:vi.fn(),confirm:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.auth}));
vi.mock("@/lib/billing/platformStripeProvider",()=>({confirmBuilderV1Upgrade:m.confirm}));
import {POST} from "../../../../../../../payment/canonical/zoebuild/billing/plan-change/confirm";
const payload={current:"basic",target:"intermediate",amountMinor:1991,asOf:"2026-12-01T05:53:30.000Z"};
const req=(body:unknown=payload,origin="http://localhost:3004")=>new Request("http://localhost:3004/api/billing/plan-change/confirm",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
beforeEach(()=>{vi.clearAllMocks();m.auth.mockResolvedValue({userId:"tester"});m.confirm.mockResolvedValue({kind:"awaiting_webhook",target:"intermediate"});for(const [k,v] of Object.entries({NODE_ENV:"development",ZOEBUILD_V1_TEST_USER_ID:"tester",ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1",ZOEBUILD_V1_TEST_UPGRADE_CONFIRM:"1",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64),DATABASE_URL:"postgresql://localhost:55432/learnoir_db",NEXT_PUBLIC_ZOEBUILD_ORIGIN:"http://localhost:3004"}))vi.stubEnv(k,v);});
afterEach(()=>vi.unstubAllEnvs());
describe("test upgrade confirmation",()=>{
 it("rejects a foreign origin before authorization",async()=>{expect((await POST(req(payload,"https://foreign.invalid"))).status).toBe(403);expect(m.auth).not.toHaveBeenCalled();expect(m.confirm).not.toHaveBeenCalled();});
 it("requires a verified session",async()=>{m.auth.mockResolvedValue({userId:null});expect((await POST(req())).status).toBe(401);expect(m.confirm).not.toHaveBeenCalled();});
 it("uses the authenticated account and rejects missing catalog or disabled local confirmation",async()=>{m.auth.mockResolvedValue({userId:"other"});expect((await POST(req())).status).toBe(202);expect(m.confirm).toHaveBeenCalledWith(expect.objectContaining({userId:"other"}));m.confirm.mockClear();m.auth.mockResolvedValue({userId:"tester"});vi.stubEnv("NODE_ENV","production");{const denied=await POST(req());expect(denied.status).toBe(503);expect(await denied.json()).toEqual({code:"BUILDER_UPGRADE_CONFIRM_UNAVAILABLE"});}vi.stubEnv("NODE_ENV","development");vi.stubEnv("ZOEBUILD_V1_TEST_UPGRADE_CONFIRM","");{const denied=await POST(req());expect(denied.status).toBe(503);expect(await denied.json()).toEqual({code:"BUILDER_UPGRADE_CONFIRM_UNAVAILABLE"});}expect(m.confirm).not.toHaveBeenCalled();});
 it("rejects additional identity or price, invalid amount and non-upgrades",async()=>{for(const body of [{...payload,userId:"other"},{...payload,priceId:"price_fake"},{...payload,amountMinor:0},{...payload,amountMinor:"1991"},{...payload,asOf:"bad"},{...payload,current:"intermediate",target:"basic"},{...payload,target:"free"},{...payload,current:"free"}])expect((await POST(req(body))).status).toBe(400);expect(m.confirm).not.toHaveBeenCalled();});
 it("dispatches only one verified command and returns pending, not paid",async()=>{const r=await POST(req());expect(r.status).toBe(202);expect(r.headers.get("cache-control")).toBe("no-store");expect(await r.json()).toEqual({kind:"awaiting_webhook",target:"intermediate"});expect(m.confirm).toHaveBeenCalledExactlyOnceWith({userId:"tester",expectedCurrent:"basic",target:"intermediate",amountMinor:1991,asOf:payload.asOf});});
 it("allows a fresh review only on explicit pre-dispatch quote rejection",async()=>{m.confirm.mockRejectedValue(Error("BUILDER_UPGRADE_QUOTE_CHANGED"));const r=await POST(req());expect(r.status).toBe(409);expect(await r.json()).toEqual({code:"BUILDER_UPGRADE_QUOTE_STALE"});});
 it("does not promise no payment or retry on an uncertain outcome",async()=>{m.confirm.mockRejectedValue(Error("network error"));const r=await POST(req());expect(r.status).toBe(409);expect(await r.json()).toEqual({code:"BUILDER_UPGRADE_CHECK_STATUS_NO_RETRY"});expect(m.confirm).toHaveBeenCalledTimes(1);});
});

it("admits the authenticated route with an explicit production catalog, not a test flag",async()=>{
 for(const [key,value] of Object.entries({NODE_ENV:"production",PAYMENT_RUNTIME:"canonical",PAYMENT_DATABASE:"zoeskoul",PAYMENT_ENVIRONMENT:"live",PAYMENT_DB_SYSTEM_ID:"123",DATABASE_URL:"postgresql://zoeskoul_payment:fixture@zoeskoul-postgres17:5432/zoeskoul",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",UPSTASH_REDIS_REST_URL:"https://redis.example",UPSTASH_REDIS_REST_TOKEN:"fixture",LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture",ZOEBUILD_V1_LIVE_REVISION_ID:"b".repeat(64),ZOEBUILD_V1_TEST_UPGRADE_CONFIRM:""}))vi.stubEnv(key,value);
 expect((await POST(req())).status).toBe(400);
 expect((await POST(req({...payload,reviewBinding:"c".repeat(64)}))).status).toBe(202);expect(m.confirm).toHaveBeenCalledOnce();
 vi.stubEnv("ZOEBUILD_V1_LIVE_REVISION_ID",undefined);{const denied=await POST(req());expect(denied.status).toBe(503);expect(await denied.json()).toEqual({code:"BUILDER_UPGRADE_CONFIRM_UNAVAILABLE"});}expect(m.confirm).toHaveBeenCalledOnce();
});


it("admits explicit staging only with the existing production-built review boundary",async()=>{
 for(const [k,v] of Object.entries({NODE_ENV:"production",ZOEBUILD_BILLING_ENVIRONMENT:"staging",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",ZOEBUILD_STAGING_DB_SYSTEM_ID:"123",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64),ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1"}))vi.stubEnv(k,v);
 expect((await POST(req())).status).toBe(400);
 expect((await POST(req({...payload,reviewBinding:"c".repeat(64)}))).status).toBe(202);
 expect(m.confirm).toHaveBeenCalledOnce();
 vi.stubEnv("ZOEBUILD_STAGING_DB_SYSTEM_ID","456");
 expect((await POST(req({...payload,reviewBinding:"c".repeat(64)}))).status).toBe(503);
 expect(m.confirm).toHaveBeenCalledOnce();
});
