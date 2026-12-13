import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
const mode=process.env.ZOEBUILD_V1_UPGRADE_ACCEPTANCE;
const enabled=mode==="QUOTE_ONLY"||mode==="CONFIRM_ONE_TEST_UPGRADE";
describe.runIf(enabled)("V1 real Stripe test-mode upgrade",()=>{
 it("quotes or explicitly dispatches one same-subscription upgrade",async()=>{
  vi.stubEnv("NODE_ENV","development");
  const {localPlanChangeAcceptanceAllowed,isPlanChangeTarget}=await import("./v1PlanChangeReview");
  const {readBuilderV1TestUpgradeQuote,confirmBuilderV1Upgrade}=await import("./platformStripeProvider");
  const userId=process.env.ZOEBUILD_V1_TEST_USER_ID??"",target=process.env.ZOEBUILD_V1_UPGRADE_TARGET;
  if(!localPlanChangeAcceptanceAllowed(userId,process.env)||!isPlanChangeTarget(target)||target==="free")throw Error("BUILDER_UPGRADE_ACCEPTANCE_REFUSED");
  if(mode==="QUOTE_ONLY"){
   const quote=await readBuilderV1TestUpgradeQuote(userId,target);
   expect(quote.target).toBe(target);expect(quote.amountMinor).toBeGreaterThan(0);
   console.log("V1_STRIPE_UPGRADE_QUOTE="+JSON.stringify(quote));
   console.log("V1_STRIPE_UPGRADE_QUOTE=PASS");return;
  }
  const result=await confirmBuilderV1Upgrade({userId,target,amountMinor:Number(process.env.ZOEBUILD_V1_UPGRADE_APPROVED_MINOR),asOf:process.env.ZOEBUILD_V1_UPGRADE_APPROVED_AT??""});
  console.log("V1_STRIPE_UPGRADE_DISPATCH="+JSON.stringify(result));
  if(result.kind!=="awaiting_webhook")throw Error("V1_UPGRADE_PAYMENT_ACTION_REQUIRED_NO_RETRY");
  // No grants from this test. Observe the canonical webhook's committed proof.
  const {readBuilderPaidAccess}=await import("@zoeskoul/platform-server/billing/platformBuilderPaidAccess");
  const {prisma}=await import("@zoeskoul/platform-server/prisma");
  for(let attempt=0;attempt<20;attempt++){
   const access=await readBuilderPaidAccess({client:prisma,userId});
   if(access?.packageKey===target){console.log("V1_STRIPE_UPGRADE_WEBHOOK_SETTLEMENT=PASS");return;}
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw Error("V1_UPGRADE_WEBHOOK_SETTLEMENT_PENDING_NO_RETRY");
 },60000);
});
