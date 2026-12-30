import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({auth:vi.fn(),review:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.auth}));
vi.mock("@/lib/billing/platformStripeProvider",()=>({readBuilderV1PlanChangeReview:m.review}));
import {GET} from "../../../../../../../payment/canonical/zoebuild/billing/plan-change/review";
const req=(query="target=intermediate")=>new Request(`http://localhost:3004/api/billing/plan-change/review?${query}`);
beforeEach(()=>{vi.clearAllMocks();m.auth.mockResolvedValue({userId:"tester"});m.review.mockResolvedValue({current:"basic",target:"intermediate",confirmationEnabled:false});for(const [k,v] of Object.entries({NODE_ENV:"development",ZOEBUILD_V1_TEST_USER_ID:"tester",ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64),DATABASE_URL:"postgresql://localhost:55432/learnoir_db"}))vi.stubEnv(k,v);});
afterEach(()=>vi.unstubAllEnvs());
describe("plan change review boundary",()=>{
 it("requires fresh authority and signed account",async()=>{m.auth.mockResolvedValue({userId:null});expect((await GET(req())).status).toBe(401);expect(m.auth).toHaveBeenCalledWith(expect.any(Request),{requireAuthority:true});expect(m.review).not.toHaveBeenCalled();});
 it("passes another authenticated account only to its own review and refuses unconfigured production",async()=>{m.auth.mockResolvedValue({userId:"other"});expect((await GET(req())).status).toBe(200);expect(m.review).toHaveBeenCalledWith("other","intermediate");m.review.mockClear();m.auth.mockResolvedValue({userId:"tester"});vi.stubEnv("NODE_ENV","production");{const denied=await GET(req());expect(denied.status).toBe(503);expect(await denied.json()).toEqual({code:"BUILDER_PLAN_CHANGE_UNAVAILABLE"});}expect(m.review).not.toHaveBeenCalled();});
 it("rejects browser-selected identity, price and ambiguous targets",async()=>{for(const q of ["target=price_x","target=basic&target=advanced","target=advanced&userId=other","target=advanced&priceId=price_x"])expect((await GET(req(q))).status).toBe(400);expect(m.review).not.toHaveBeenCalled();});
 it("returns only authenticated review with no cache",async()=>{const r=await GET(req());expect(r.status).toBe(200);expect(r.headers.get("cache-control")).toBe("no-store");expect(m.review).toHaveBeenCalledWith("tester","intermediate");expect(await r.json()).toMatchObject({confirmationEnabled:false});});
 it("does not infer eligibility when verification fails",async()=>{m.review.mockRejectedValue(Error("private"));const r=await GET(req());expect(r.status).toBe(409);expect(await r.json()).toEqual({code:"BUILDER_PLAN_CHANGE_REVIEW_UNAVAILABLE"});});
});

it("admits the authenticated route with an explicit production catalog, not a test flag",async()=>{
 for(const [key,value] of Object.entries({NODE_ENV:"production",PAYMENT_RUNTIME:"canonical",PAYMENT_DATABASE:"zoeskoul",PAYMENT_ENVIRONMENT:"live",PAYMENT_DB_SYSTEM_ID:"123",DATABASE_URL:"postgresql://zoeskoul_payment:fixture@zoeskoul-postgres17:5432/zoeskoul",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",UPSTASH_REDIS_REST_URL:"https://redis.example",UPSTASH_REDIS_REST_TOKEN:"fixture",LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture",ZOEBUILD_V1_LIVE_REVISION_ID:"b".repeat(64),ZOEBUILD_V1_TEST_UPGRADE_CONFIRM:""}))vi.stubEnv(key,value);
 expect((await GET(req())).status).toBe(200);expect(m.review).toHaveBeenCalledOnce();
 vi.stubEnv("ZOEBUILD_V1_LIVE_REVISION_ID",undefined);{const denied=await GET(req());expect(denied.status).toBe(503);expect(await denied.json()).toEqual({code:"BUILDER_PLAN_CHANGE_UNAVAILABLE"});}expect(m.review).toHaveBeenCalledOnce();
});


it("admits explicit staging only with the existing production-built review boundary",async()=>{
 for(const [k,v] of Object.entries({NODE_ENV:"production",ZOEBUILD_BILLING_ENVIRONMENT:"staging",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",ZOEBUILD_STAGING_DB_SYSTEM_ID:"123",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64),ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1"}))vi.stubEnv(k,v);
 expect((await GET(req())).status).toBe(200);
 vi.stubEnv("ZOEBUILD_STAGING_DB_SYSTEM_ID","456");
 expect((await GET(req())).status).toBe(503);
 expect(m.review).toHaveBeenCalledOnce();
});
