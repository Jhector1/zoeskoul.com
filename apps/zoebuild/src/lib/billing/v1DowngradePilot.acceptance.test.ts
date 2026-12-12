import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
const enabled=process.env.ZOEBUILD_V1_DOWNGRADE_ACCEPTANCE==="SCHEDULE_ONE_TEST_DOWNGRADE";
describe.runIf(enabled)("V1 controlled Stripe downgrade schedule",()=>{
 it("schedules a paid downgrade without changing the current price or access",async()=>{
  vi.stubEnv("NODE_ENV","development");
  const {scheduleBuilderV1Downgrade}=await import("./platformStripeProvider");
  const result=await scheduleBuilderV1Downgrade({userId:process.env.ZOEBUILD_V1_TEST_USER_ID??"",target:"basic",expectedCurrent:"intermediate",expectedPeriodEnd:process.env.ZOEBUILD_V1_DOWNGRADE_PERIOD_END??"",expectedMonthlyMinor:1500});
  expect(result.kind).toBe("scheduled");expect(result.nextAmountMinor).toBe(1500);
  console.log("V1_STRIPE_DOWNGRADE_SCHEDULE="+JSON.stringify(result));
  console.log("V1_STRIPE_DOWNGRADE_SCHEDULE=PASS");
 },60000);
});
