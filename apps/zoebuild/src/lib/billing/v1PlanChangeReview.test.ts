import {describe,expect,it} from "vitest";
import {isPlanChangeTarget,projectV1PlanChangeReview,projectV1UpgradeConfirmation,projectV1DowngradeConfirmation,v1DowngradeConfirmationAllowed,localPlanChangeAcceptanceAllowed,builderPlanChangeRevision,builderUpgradeConfirmationAllowed,builderDowngradeConfirmationAllowed,projectVerifiedPeriodEndCancellation} from "./v1PlanChangeReview";
import type {ReviewedBuilderPackage} from "@zoeskoul/platform-server/billing/platformBuilderPlans";
const plans:ReviewedBuilderPackage[]=[
  {key:"basic",label:"Basic",priceId:"price_basic",unitAmountMinor:1500,monthlyCredits:"500",monthlyCreditUnits:"500000",nativeStorageBytes:"10737418240",features:[],state:"draft",currency:"usd",interval:"month",intervalCount:1},
  {key:"intermediate",label:"Intermediate",priceId:"price_intermediate",unitAmountMinor:3500,monthlyCredits:"2000",monthlyCreditUnits:"2000000",nativeStorageBytes:"26843545600",features:[],state:"draft",currency:"usd",interval:"month",intervalCount:1},
  {key:"advanced",label:"Advanced",priceId:"price_advanced",unitAmountMinor:7900,monthlyCredits:"6000",monthlyCreditUnits:"6000000",nativeStorageBytes:"107374182400",features:[],state:"draft",currency:"usd",interval:"month",intervalCount:1},
];
const now=new Date("2026-12-01T00:00:00Z"),periodEnd=new Date("2026-12-20T00:00:00Z");
const env={NODE_ENV:"development",ZOEBUILD_V1_TEST_USER_ID:"tester",ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64),DATABASE_URL:"postgresql://localhost:55432/learnoir_db"};
describe("V1 plan change review",()=>{
 it("reviews all six paid transitions without enabling mutation",()=>{
  for(const current of plans)for(const next of plans.filter(p=>p.key!==current.key)){
   const out=projectV1PlanChangeReview({current,target:next.key,plans,now,periodEnd});
   const upgrade=next.unitAmountMinor>current.unitAmountMinor;
   expect(out.direction).toBe(upgrade?"upgrade":"downgrade");
   expect(out.timing).toBe(upgrade?"after_verified_upgrade_payment":"period_end");
   expect(out.targetMonthlyAmountMinor).toBe(next.unitAmountMinor);
   expect(out.targetMonthlyCredits).toBe(next.monthlyCredits);
   expect(out.confirmationEnabled).toBe(false);
  }
 });
 it("enables only a verified executable quote under the test confirmation flag",()=>{
  const review={...projectV1PlanChangeReview({current:plans[0]!,target:"intermediate",plans,now,periodEnd}),upgradeProration:{amountMinor:1991,asOf:now.toISOString()}};
  expect(projectV1UpgradeConfirmation(review,true,true)).toMatchObject({confirmationEnabled:true,blocker:"UPGRADE_CONFIRMATION_READY"});
  expect(projectV1UpgradeConfirmation(review,false,true)).toMatchObject({confirmationEnabled:false,blocker:"UPGRADE_EXECUTABLE_QUOTE_UNAVAILABLE"});
  expect(projectV1UpgradeConfirmation(review,true,false).confirmationEnabled).toBe(false);
  expect(projectV1UpgradeConfirmation({...review,upgradeProration:null},true,true).confirmationEnabled).toBe(false);
  const downgrade=projectV1PlanChangeReview({current:plans[1]!,target:"basic",plans,now,periodEnd});
  expect(projectV1UpgradeConfirmation(downgrade,true,true).confirmationEnabled).toBe(false);
 });
 it("enables only eligible paid downgrades in exclusive downgrade mode",()=>{
  const review=projectV1PlanChangeReview({current:plans[1]!,target:"basic",plans,now,periodEnd});
  expect(projectV1DowngradeConfirmation(review,true,true)).toMatchObject({confirmationEnabled:true,blocker:"DOWNGRADE_CONFIRMATION_READY"});
  expect(projectV1DowngradeConfirmation(review,false,true).confirmationEnabled).toBe(false);
  expect(projectV1DowngradeConfirmation(review,true,false).confirmationEnabled).toBe(false);
  expect(projectV1DowngradeConfirmation({...review,target:"free"},true,true).confirmationEnabled).toBe(false);
  expect(v1DowngradeConfirmationAllowed({ZOEBUILD_V1_TEST_DOWNGRADE_CONFIRM:"1"})).toBe(true);
  expect(v1DowngradeConfirmationAllowed({ZOEBUILD_V1_TEST_DOWNGRADE_CONFIRM:"1",ZOEBUILD_V1_TEST_UPGRADE_CONFIRM:"1"})).toBe(false);
 });
 it("does not promise Free credits or storage before activation",()=>{
  for(const current of plans)expect(projectV1PlanChangeReview({current,target:"free",plans,now,periodEnd})).toMatchObject({direction:"downgrade",timing:"period_end",targetMonthlyAmountMinor:0,targetMonthlyCredits:null,targetStorageBytes:null,confirmationEnabled:false,blocker:"FREE_ENTITLEMENT_NOT_ACTIVE"});
 });
 it("rejects current plan, expired period, or missing target",()=>{
  expect(()=>projectV1PlanChangeReview({current:plans[0]!,target:"basic",plans,now,periodEnd})).toThrow();
  expect(()=>projectV1PlanChangeReview({current:plans[0]!,target:"advanced",plans:plans.slice(0,2),now,periodEnd})).toThrow();
  expect(()=>projectV1PlanChangeReview({current:plans[0]!,target:"advanced",plans,now,periodEnd:now})).toThrow();
  expect(isPlanChangeTarget("price_fake")).toBe(false);
 });
 it("allows authenticated local accounts, not an identity allowlist",()=>{
  expect(localPlanChangeAcceptanceAllowed("tester",env)).toBe(true);
  expect(localPlanChangeAcceptanceAllowed("other",env)).toBe(true);expect(localPlanChangeAcceptanceAllowed("",env)).toBe(false);
  for(const override of [{NODE_ENV:"production"},{ZOEBUILD_V1_TEST_CHECKOUT:"0"},{ZOEBUILD_V1_TEST_FULFILLMENT:"0"},{LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"},{DATABASE_URL:"postgresql://remote:55432/learnoir_db"},{DATABASE_URL:"postgresql://localhost:55432/other"},{DATABASE_URL:"postgresql://localhost:55432/learnoir_db?schema=other"},{ZOEBUILD_V1_TEST_REVISION_ID:"bad"}])expect(localPlanChangeAcceptanceAllowed("tester",{...env,...override})).toBe(false);
 });
});

it("uses the selected live catalog for paid plan changes without enabling the test lane",()=>{
 const revision="b".repeat(64),live={NODE_ENV:"production",PAYMENT_RUNTIME:"canonical",PAYMENT_DATABASE:"zoeskoul",PAYMENT_ENVIRONMENT:"live",PAYMENT_DB_SYSTEM_ID:"123",DATABASE_URL:"postgresql://zoeskoul_payment:fixture@zoeskoul-postgres17:5432/zoeskoul",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",UPSTASH_REDIS_REST_URL:"https://redis.example",UPSTASH_REDIS_REST_TOKEN:"fixture",LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture",ZOEBUILD_V1_LIVE_REVISION_ID:revision};
 expect(builderPlanChangeRevision("tester",live)).toBe(revision);expect(builderUpgradeConfirmationAllowed("tester",live)).toBe(true);
 expect(localPlanChangeAcceptanceAllowed("tester",live)).toBe(false);
 expect(builderDowngradeConfirmationAllowed("tester",live)).toBe(true);expect(builderDowngradeConfirmationAllowed("tester",{...live,ZOEBUILD_V1_LIVE_REVISION_ID:undefined})).toBe(false);
 expect(builderPlanChangeRevision("",live)).toBeNull();expect(builderUpgradeConfirmationAllowed("tester",{...live,ZOEBUILD_V1_LIVE_REVISION_ID:undefined})).toBe(false);
});

it("refuses a cross-revision target whose allowances or price reverse the requested tier direction",()=>{
 const current=plans[0]!,target={...plans[1]!,priceId:"price_new_intermediate"};
 expect(projectV1PlanChangeReview({current,target:"intermediate",plans:[current,target,plans[2]!],now,periodEnd}).direction).toBe("upgrade");
 for(const change of [{unitAmountMinor:1000},{monthlyCreditUnits:"400000"},{nativeStorageBytes:current.nativeStorageBytes}])
  expect(()=>projectV1PlanChangeReview({current,target:"intermediate",plans:[current,{...target,...change},plans[2]!],now,periodEnd})).toThrow("BUILDER_PLAN_CHANGE_INVALID");
});


const stagingRevision="c".repeat(64);
const stagingEnv={NODE_ENV:"production",ZOEBUILD_BILLING_ENVIRONMENT:"staging",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",ZOEBUILD_STAGING_DB_SYSTEM_ID:"123",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",ZOEBUILD_V1_TEST_REVISION_ID:stagingRevision,ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1"};
it("admits both plan-change directions in explicit staging without admitting the local acceptance harness",()=>{
 expect(builderPlanChangeRevision("tester",stagingEnv)).toBe(stagingRevision);
 expect(builderUpgradeConfirmationAllowed("tester",stagingEnv)).toBe(true);
 expect(builderDowngradeConfirmationAllowed("tester",stagingEnv)).toBe(true);
 expect(localPlanChangeAcceptanceAllowed("tester",stagingEnv)).toBe(false);
 expect(builderPlanChangeRevision("",stagingEnv)).toBeNull();
});
it.each([{ZOEBUILD_BILLING_ENVIRONMENT:undefined},{ZOEBUILD_BILLING_ENVIRONMENT:"other"},{NODE_ENV:"development"},{LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"},{ZOEBUILD_V1_LIVE_REVISION_ID:"a".repeat(64)},{ZOEBUILD_STAGING_DB_SYSTEM_ID:"999"},{ZOEBUILD_V1_TEST_CHECKOUT:"0"},{ZOEBUILD_V1_TEST_FULFILLMENT:"0"},{ZOEBUILD_V1_TEST_REVISION_ID:"bad"},{PAYMENT_RUNTIME:"canonical",PAYMENT_DATABASE:"zoeskoul",PAYMENT_ENVIRONMENT:"live",PAYMENT_DB_SYSTEM_ID:"123",DATABASE_URL:"postgresql://zoeskoul_payment:fixture@remote:5432/zoeskoul"}])("rejects unsafe staging plan change configuration %j",override=>{
 const env={...stagingEnv,...override};
 expect(builderPlanChangeRevision("tester",env)).toBeNull();
 expect(builderUpgradeConfirmationAllowed("tester",env)).toBe(false);
 expect(builderDowngradeConfirmationAllowed("tester",env)).toBe(false);
});

describe("verified cancellation supersedes a detached downgrade schedule",()=>{
 const end=Date.parse("2027-01-28T14:33:17.000Z")/1000;
 const fixture=()=>({current:"advanced" as const,periodEnd:end,remote:{cancelAt:null as string|null,cancelAtPeriodEnd:false},subscription:{cancel_at:null as number|null,cancel_at_period_end:false,schedule:null as unknown,pending_update:null as unknown}});
 it("recognizes explicit Stripe cancel_at at the verified period end",()=>{
  const f=fixture();f.remote.cancelAt=new Date(end*1000).toISOString();f.subscription.cancel_at=end;
  expect(projectVerifiedPeriodEndCancellation(f)).toEqual({kind:"cancellation_scheduled",current:"advanced",effectiveAt:f.remote.cancelAt});
 });
 it("recognizes the alternate cancel_at_period_end flag",()=>{
  const f=fixture();f.remote.cancelAtPeriodEnd=true;f.subscription.cancel_at_period_end=true;
  expect(projectVerifiedPeriodEndCancellation(f)).toEqual({kind:"cancellation_scheduled",current:"advanced",effectiveAt:new Date(end*1000).toISOString()});
 });
 it("does not infer cancellation from the absence of a schedule",()=>expect(projectVerifiedPeriodEndCancellation(fixture())).toBeNull());
 it("does not hide an existing schedule or pending upgrade when cancellation conflicts",()=>{
  const f=fixture();f.remote.cancelAt=new Date(end*1000).toISOString();f.subscription.cancel_at=end;f.subscription.schedule="sub_sched_1";
  expect(()=>projectVerifiedPeriodEndCancellation(f)).toThrow();f.subscription.schedule=null;f.subscription.pending_update={};
  expect(()=>projectVerifiedPeriodEndCancellation(f)).toThrow();
 });
 it("does not accept inconsistent or non-period-end cancellation evidence",()=>{
  const f=fixture();f.remote.cancelAt=new Date(end*1000).toISOString();f.subscription.cancel_at=end-1;
  expect(()=>projectVerifiedPeriodEndCancellation(f)).toThrow();f.remote.cancelAt=new Date((end-1)*1000).toISOString();
  expect(()=>projectVerifiedPeriodEndCancellation(f)).toThrow();
 });
});
