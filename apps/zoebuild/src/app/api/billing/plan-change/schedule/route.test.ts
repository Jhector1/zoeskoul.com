import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({auth:vi.fn(),read:vi.fn(),schedule:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.auth}));
vi.mock("@/lib/billing/platformStripeProvider",()=>({readBuilderV1ScheduleStatus:m.read,scheduleBuilderV1Downgrade:m.schedule}));
import {GET,POST} from "../../../../../../../payment/canonical/zoebuild/billing/plan-change/schedule";
const url="http://localhost:3004/api/billing/plan-change/schedule";
const payload={current:"intermediate",target:"basic",periodEnd:"2027-01-01T02:33:10.000Z",monthlyAmountMinor:1500};
const result={kind:"scheduled",current:"intermediate",target:"basic",effectiveAt:payload.periodEnd,nextAmountMinor:1500,currency:"usd"};
const req=(body:unknown=payload,origin="http://localhost:3004")=>new Request(url,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
beforeEach(()=>{vi.clearAllMocks();m.auth.mockResolvedValue({userId:"tester"});m.read.mockResolvedValue(result);m.schedule.mockResolvedValue({...result,scheduleId:"sub_sched_private"});for(const [k,v] of Object.entries({NODE_ENV:"development",ZOEBUILD_V1_TEST_USER_ID:"tester",ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1",ZOEBUILD_V1_TEST_DOWNGRADE_CONFIRM:"1",ZOEBUILD_V1_TEST_UPGRADE_CONFIRM:"0",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64),DATABASE_URL:"postgresql://localhost:55432/learnoir_db",NEXT_PUBLIC_ZOEBUILD_ORIGIN:"http://localhost:3004"}))vi.stubEnv(k,v);});
afterEach(()=>vi.unstubAllEnvs());
describe("paid downgrade UI boundary",()=>{
 it("reads only the owned schedule without enabling a mutation",async()=>{vi.stubEnv("ZOEBUILD_V1_TEST_DOWNGRADE_CONFIRM","0");const r=await GET(new Request(url));expect(r.status).toBe(200);expect(r.headers.get("cache-control")).toBe("no-store");expect(await r.json()).toEqual(result);expect(m.read).toHaveBeenCalledWith("tester");expect(m.schedule).not.toHaveBeenCalled();});
 it("requires authority and uses the authenticated account; rejects query identities",async()=>{m.auth.mockResolvedValue({userId:null});expect((await GET(new Request(url))).status).toBe(401);m.auth.mockResolvedValue({userId:"other"});expect((await POST(req())).status).toBe(202);expect(m.schedule).toHaveBeenCalledWith(expect.objectContaining({userId:"other"}));m.schedule.mockClear();m.auth.mockResolvedValue({userId:"tester"});expect((await GET(new Request(url+"?userId=other"))).status).toBe(400);expect(m.read).not.toHaveBeenCalled();expect(m.schedule).not.toHaveBeenCalled();});
 it("refuses foreign origins and simultaneous upgrade mode",async()=>{expect((await POST(req(payload,"https://foreign.invalid"))).status).toBe(403);vi.stubEnv("ZOEBUILD_V1_TEST_UPGRADE_CONFIRM","1");{const denied=await POST(req());expect(denied.status).toBe(503);expect(await denied.json()).toEqual({code:"BUILDER_DOWNGRADE_UNAVAILABLE"});}expect(m.schedule).not.toHaveBeenCalled();});
 it("rejects Free, upgrades, invalid prices and untrusted extra fields",async()=>{for(const body of [{...payload,target:"free"},{...payload,target:"advanced"},{...payload,monthlyAmountMinor:0},{...payload,priceId:"price_fake"},{...payload,periodEnd:"bad"}])expect((await POST(req(body))).status).toBe(400);expect(m.schedule).not.toHaveBeenCalled();});
 it("uses the same scheduling service with exact review and hides Stripe IDs",async()=>{const r=await POST(req());expect(r.status).toBe(202);expect(await r.json()).toEqual(result);expect(m.schedule).toHaveBeenCalledExactlyOnceWith({userId:"tester",target:"basic",expectedCurrent:"intermediate",expectedPeriodEnd:payload.periodEnd,expectedMonthlyMinor:1500});});
 it("never retries an uncertain outcome or converts an error to no schedule",async()=>{m.schedule.mockRejectedValue(Error("unknown"));expect(await (await POST(req())).json()).toEqual({code:"BUILDER_DOWNGRADE_CHECK_STATUS_NO_RETRY"});m.read.mockRejectedValue(Error("unknown"));expect((await GET(new Request(url))).status).toBe(409);expect(m.schedule).toHaveBeenCalledTimes(1);});
});

it("uses the canonical live catalog for downgrade admission, never stale local flags",async()=>{
 for(const [key,value] of Object.entries({NODE_ENV:"production",PAYMENT_RUNTIME:"canonical",PAYMENT_DATABASE:"zoeskoul",PAYMENT_ENVIRONMENT:"live",PAYMENT_DB_SYSTEM_ID:"123",DATABASE_URL:"postgresql://zoeskoul_payment:fixture@zoeskoul-postgres17:5432/zoeskoul",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",UPSTASH_REDIS_REST_URL:"https://redis.example",UPSTASH_REDIS_REST_TOKEN:"fixture",LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture",ZOEBUILD_V1_LIVE_REVISION_ID:"b".repeat(64)}))vi.stubEnv(key,value);
 expect((await POST(req())).status).toBe(400);
 expect((await POST(req({...payload,reviewBinding:"c".repeat(64)}))).status).toBe(202);expect(m.schedule).toHaveBeenCalledOnce();
 vi.stubEnv("ZOEBUILD_V1_LIVE_REVISION_ID",undefined);{const denied=await POST(req());expect(denied.status).toBe(503);expect(await denied.json()).toEqual({code:"BUILDER_DOWNGRADE_UNAVAILABLE"});}expect(m.schedule).toHaveBeenCalledOnce();
 vi.stubEnv("ZOEBUILD_V1_LIVE_REVISION_ID","b".repeat(64));
 expect((await GET(new Request(url))).status).toBe(200);expect(m.read).toHaveBeenCalledWith("tester");
});


it("admits explicit staging only with the existing production-built review boundary",async()=>{
 for(const [k,v] of Object.entries({NODE_ENV:"production",ZOEBUILD_BILLING_ENVIRONMENT:"staging",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",ZOEBUILD_STAGING_DB_SYSTEM_ID:"123",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64),ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1"}))vi.stubEnv(k,v);
 expect((await POST(req())).status).toBe(400);
 expect((await POST(req({...payload,reviewBinding:"c".repeat(64)}))).status).toBe(202);
 expect(m.schedule).toHaveBeenCalledOnce();
 vi.stubEnv("ZOEBUILD_STAGING_DB_SYSTEM_ID","456");
 expect((await POST(req({...payload,reviewBinding:"c".repeat(64)}))).status).toBe(503);
 expect(m.schedule).toHaveBeenCalledOnce();
});

it("returns an authenticated recovery link repeatedly without dispatching a mutation",async()=>{
 const pending={kind:"pending_payment",current:"basic",target:"intermediate",amountMinor:1000,currency:"usd",expiresAt:payload.periodEnd,paymentUrl:"https://invoice.stripe.com/i/acct_fixture/invoice_fixture"};
 m.read.mockResolvedValue(pending);
 for(let i=0;i<2;i++){
  const r=await GET(new Request(url));expect(r.status).toBe(200);expect(r.headers.get("cache-control")).toBe("no-store");expect(await r.json()).toEqual(pending);
 }
 expect(m.read).toHaveBeenCalledTimes(2);expect(m.read).toHaveBeenCalledWith("tester");expect(m.schedule).not.toHaveBeenCalled();
});
it("returns verified cancellation instead of a stale paid downgrade",async()=>{
 const cancellation={kind:"cancellation_scheduled",current:"advanced",effectiveAt:payload.periodEnd};m.read.mockResolvedValue(cancellation);
 const r=await GET(new Request(url));expect(r.status).toBe(200);expect(await r.json()).toEqual(cancellation);expect(m.schedule).not.toHaveBeenCalled();
});
