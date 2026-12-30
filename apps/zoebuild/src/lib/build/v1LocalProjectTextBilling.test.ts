import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {randomBytes} from "node:crypto";
const m=vi.hoisted(()=>({query:vi.fn(),free:vi.fn(),paid:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:m.query}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({readBuilderFreeMonth:m.free}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderPaidAccess",()=>({readBuilderPaidAccess:m.paid}));
import {localProjectTextScope,deriveLocalProjectTextPolicy,resolveLocalProjectTextPolicy,LOCAL_PROJECT_TEXT_CANDIDATE,LOCAL_PROJECT_TEXT_APPROVAL} from "./v1LocalProjectTextBilling";
import {deriveZoeBuildAttemptReservation,ZOEBUILD_VERIFIED_AI_BILLING_PROFILES} from "./verifiedAiCreditReservationPolicy";
import {ZOEBUILD_APPROVED_BILLING_OPERATIONS} from "./productionAiBillingReadiness";
const env={NODE_ENV:"development",DATABASE_URL:"postgresql://localhost:55432/learnoir_db?schema=public",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture"};
const start=Date.parse(LOCAL_PROJECT_TEXT_APPROVAL.effectiveFrom);
const end=Date.parse(LOCAL_PROJECT_TEXT_APPROVAL.effectiveUntil);
const at=new Date(start+60*60*1000);
const identity={db:"learnoir_db",addr:"127.0.0.1",port:55432,schema:"public",recovery:false};
const platformDescriptor=Object.getOwnPropertyDescriptor(process,"platform")!;
const resolve=(userId:string,fundingScope?:"free_generation")=>resolveLocalProjectTextPolicy({userId,fundingScope,candidate:LOCAL_PROJECT_TEXT_CANDIDATE,at});
beforeEach(()=>{vi.resetAllMocks();for(const key of ["ZOEBUILD_AI_CREDITS_ENFORCEMENT","ZOEBUILD_V1_TEST_FREE_CHAT","ZOEBUILD_V1_TEST_CHECKOUT","ZOEBUILD_V1_TEST_FULFILLMENT"])vi.stubEnv(key,undefined);for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);Object.defineProperty(process,"platform",{...platformDescriptor,value:"darwin"});vi.stubEnv("OPENAI_API_KEY","fixture-key");vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V1",randomBytes(32).toString("base64"));vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V2","");vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V3","");vi.stubEnv("ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID","v1");m.query.mockResolvedValue([identity]);m.free.mockResolvedValue({kind:"active"});m.paid.mockResolvedValue({packageKey:"basic"});});
afterEach(()=>{Object.defineProperty(process,"platform",platformDescriptor);vi.unstubAllEnvs();});
describe("FREE7D local project text policy",()=>{
  it("enables local metered policy independent of account IDs",()=>{for(const user of ["free","paid","other"])expect(localProjectTextScope(user,env,"darwin")).toBe("test");expect(localProjectTextScope("",env,"darwin")).toBeNull();});
  it.each([{NODE_ENV:"production"},{DATABASE_URL:"postgresql://remote:55432/learnoir_db"},{DATABASE_URL:"postgresql://localhost:5432/learnoir_db"},{DATABASE_URL:"postgresql://localhost:55432/learnoir_db?options=bad"}])("refuses unsafe environment %o",overrides=>expect(localProjectTextScope("free",{...env,...overrides},"darwin")).toBeNull());
  it("does not depend on retired text or checkout pilot switches",async()=>{for(const key of ["ZOEBUILD_AI_CREDITS_ENFORCEMENT","ZOEBUILD_V1_TEST_FREE_CHAT","ZOEBUILD_V1_TEST_CHECKOUT","ZOEBUILD_V1_TEST_FULFILLMENT"])vi.stubEnv(key,"0");await expect(resolve("free","free_generation")).resolves.toMatchObject({maxOutputTokens:4096});await expect(resolve("paid")).resolves.toMatchObject({maxOutputTokens:4096});});
  it("allows funded Free without Stripe but refuses paid without a test key",async()=>{vi.stubEnv("LEARNOIR_STRIPE_SECRET_KEY",undefined);await expect(resolve("free","free_generation")).resolves.toMatchObject({maxOutputTokens:4096});await expect(resolve("paid")).rejects.toThrow("AI_LOCAL_TEXT_SCOPE_REFUSED");expect(m.paid).not.toHaveBeenCalled();});
  it("refuses Linux and paid live Stripe configuration",()=>{expect(localProjectTextScope("free",env,"linux")).toBeNull();expect(localProjectTextScope("paid",{...env,LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"},"darwin")).toBeNull();});
  it("derives the existing standard-rate conservative 910-unit ceiling, without registering production approvals",()=>{const policy=deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE,at);expect(deriveZoeBuildAttemptReservation({candidate:LOCAL_PROJECT_TEXT_CANDIDATE,policy,occurredAt:at})).toMatchObject({maximumCostUsdNano:"4548000",maximumUnits:"910",maxOutputTokens:4096});expect(ZOEBUILD_VERIFIED_AI_BILLING_PROFILES).toHaveLength(0);expect(ZOEBUILD_APPROVED_BILLING_OPERATIONS).toHaveLength(0);});
  it("prices the larger agent-only ceiling using the same rate review",async()=>{
    const policy=deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE,at,"agent_step");
    expect(deriveZoeBuildAttemptReservation({candidate:LOCAL_PROJECT_TEXT_CANDIDATE,policy,occurredAt:at})).toMatchObject({maximumCostUsdNano:"42192000",maximumUnits:"8439",maxOutputTokens:16384});
    expect(policy.maxCombinedInputTokens).toBe(272000);
    expect(deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE,at).maxCombinedInputTokens).toBe(20000);
    await expect(resolveLocalProjectTextPolicy({userId:"free",fundingScope:"free_generation",candidate:LOCAL_PROJECT_TEXT_CANDIDATE,at,purpose:"agent_step"})).resolves.toMatchObject({maxOutputTokens:16384,maxBillableOutputTokens:16384});
    expect(deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE,at).maxOutputTokens).toBe(4096);
  });
  it("rejects unreviewed models and expired snapshots",()=>{expect(()=>deriveLocalProjectTextPolicy({...LOCAL_PROJECT_TEXT_CANDIDATE,model:"unknown"},at)).toThrow("AI_LOCAL_TEXT_MODEL_REFUSED");expect(()=>deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE,new Date("2026-12-14T02:03:00.000Z"))).toThrow();});
  it("has an explicit 30-day approval with exclusive expiry and no retroactive renewal",()=>{
    expect(end-start).toBe(30*86400000);
    for(const instant of [start,end-1]){
      const policy=deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE,new Date(instant));
      expect(policy.pricingVersionId).toBe("v1-local-project-text-20261230");
      expect(policy.pricingCatalog[0]).toMatchObject({effectiveFrom:LOCAL_PROJECT_TEXT_APPROVAL.effectiveFrom,effectiveUntil:LOCAL_PROJECT_TEXT_APPROVAL.effectiveUntil});
      expect(policy.evidence.verifiedAt).toBe(LOCAL_PROJECT_TEXT_APPROVAL.effectiveFrom);
    }
    expect(()=>deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE,new Date(start-1))).toThrow();
    expect(()=>deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE,new Date(end))).toThrow("AI_BILLING_REVIEW_PRICE_VERSION_MISMATCH");
  });
  it("requires actual funded Free or paid identity and writer",async()=>{await expect(resolve("free","free_generation")).resolves.toMatchObject({maxCombinedInputTokens:20000});await expect(resolve("paid")).resolves.toMatchObject({maxOutputTokens:4096});expect(m.free).toHaveBeenCalledTimes(1);expect(m.paid).toHaveBeenCalledTimes(1);});
  it("does not authorize another account without independent funding proof",async()=>{m.paid.mockResolvedValue(null);await expect(resolve("other")).rejects.toThrow("AI_LOCAL_TEXT_FUNDING_REQUIRED");expect(m.paid).toHaveBeenCalledWith(expect.objectContaining({userId:"other"}));});
  it("never substitutes a paid wallet for Free or vice versa",async()=>{m.paid.mockResolvedValue(null);await expect(resolve("free")).rejects.toThrow("AI_LOCAL_TEXT_FUNDING_REQUIRED");m.free.mockResolvedValue({kind:"eligible"});await expect(resolve("paid","free_generation")).rejects.toThrow("AI_LOCAL_TEXT_FUNDING_REQUIRED");});
  it("uses the same account's paid funding after explicit resume without changing environment",async()=>{await expect(resolve("same","free_generation")).resolves.toMatchObject({maxOutputTokens:4096});m.free.mockRejectedValue(Object.assign(Error(),{code:"V1_FREE_FUNDING_CONFLICT"}));await expect(resolve("same")).resolves.toMatchObject({maxOutputTokens:4096});await expect(resolve("same","free_generation")).rejects.toThrow();expect(m.paid).toHaveBeenCalledWith(expect.objectContaining({userId:"same"}));});
  it.each([{...identity,addr:"10.0.0.1"},{...identity,port:5432},{...identity,db:"other"},{...identity,recovery:true}])("refuses actual DB identity %o",async row=>{m.query.mockResolvedValue([row]);await expect(resolve("free","free_generation")).rejects.toThrow("AI_LOCAL_TEXT_DB_REFUSED");expect(m.free).not.toHaveBeenCalled();});
  it("blocks missing funding or missing writer",async()=>{m.free.mockResolvedValue({kind:"eligible"});await expect(resolve("free","free_generation")).rejects.toThrow("AI_LOCAL_TEXT_FUNDING_REQUIRED");m.paid.mockResolvedValue(null);await expect(resolve("paid")).rejects.toThrow("AI_LOCAL_TEXT_FUNDING_REQUIRED");m.paid.mockResolvedValue({packageKey:"basic"});vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V1","");await expect(resolve("paid")).rejects.toThrow("AI_LOCAL_TEXT_READINESS_REQUIRED");});
});
