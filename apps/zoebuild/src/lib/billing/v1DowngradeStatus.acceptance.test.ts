import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
describe.runIf(process.env.ZOEBUILD_V1_DOWNGRADE_ACCEPTANCE==="READ_EXISTING_SCHEDULE")("V1 read-only scheduled downgrade",()=>{
 it("verifies the existing Stripe schedule and next renewal",async()=>{
  vi.stubEnv("NODE_ENV","development");
  const {readBuilderV1ScheduleStatus}=await import("./platformStripeProvider");
  const result=await readBuilderV1ScheduleStatus(process.env.ZOEBUILD_V1_TEST_USER_ID??"");
  expect(result).toEqual({kind:"scheduled",current:"intermediate",target:"basic",effectiveAt:process.env.ZOEBUILD_V1_DOWNGRADE_PERIOD_END,nextAmountMinor:1500,currency:"usd"});
  console.log("V1_DOWNGRADE_STATUS="+JSON.stringify(result));
  console.log("V1_DOWNGRADE_STATUS=PASS");
 },60000);
});
