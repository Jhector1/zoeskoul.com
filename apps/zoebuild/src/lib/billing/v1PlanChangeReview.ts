import {selectedLiveBuilderRevision} from "./productionBuilderCheckoutPolicy";
import {isBuilderV1LocalTestDatabase,isBuilderStagingBilling,isBuilderStagingBillingConfigured} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
import type { ReviewedBuilderPackage } from "@zoeskoul/platform-server/billing/platformBuilderPlans";

import type {V1UpgradeProration} from "./v1UpgradeProration";

export type PlanChangeTarget = "free" | "basic" | "intermediate" | "advanced";
export function isPlanChangeTarget(value: unknown): value is PlanChangeTarget {
  return value === "free" || value === "basic" || value === "intermediate" || value === "advanced";
}

// Authenticated accounts in the test environment may request their own review.
export function localPlanChangeAcceptanceAllowed(userId:string, env:Readonly<Record<string,string|undefined>>):boolean {
  if (!userId.trim() || env.NODE_ENV !== "development" ||
      env.ZOEBUILD_V1_TEST_CHECKOUT !== "1" || env.ZOEBUILD_V1_TEST_FULFILLMENT !== "1" ||
      !env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_") || !/^[a-f0-9]{64}$/.test(env.ZOEBUILD_V1_TEST_REVISION_ID ?? "")) return false;
  return isBuilderV1LocalTestDatabase(env);
}

/** One catalog selection for both the review and the server-owned command.
 * Live authorization still requires the full catalog and operational checks. */
export function builderPlanChangeRevision(userId:string,env:Readonly<Record<string,string|undefined>>):string|null {
 if(!userId.trim())return null;
 if(isBuilderStagingBilling(env))return isBuilderStagingBillingConfigured(env)?env.ZOEBUILD_V1_TEST_REVISION_ID!:null;
 return env.NODE_ENV==="production"?selectedLiveBuilderRevision(env):localPlanChangeAcceptanceAllowed(userId,env)?env.ZOEBUILD_V1_TEST_REVISION_ID!:null;
}
export function builderUpgradeConfirmationAllowed(userId:string,env:Readonly<Record<string,string|undefined>>):boolean {
 return Boolean(builderPlanChangeRevision(userId,env))&&(env.NODE_ENV==="production"||env.ZOEBUILD_V1_TEST_UPGRADE_CONFIRM==="1");
}

export type PlanChangeReview = Readonly<{
  current:ReviewedBuilderPackage["key"]; target:PlanChangeTarget;
  direction:"upgrade"|"downgrade"; timing:"after_verified_upgrade_payment"|"period_end";
  currentPeriodEnd:string; currency:string; currentMonthlyAmountMinor:number;
  targetMonthlyAmountMinor:number; targetMonthlyCredits:string|null; targetStorageBytes:string|null;
  upgradeProration?:V1UpgradeProration|null;
  reviewBinding?:string;
  confirmationEnabled:boolean; blocker:"UPGRADE_PRORATION_SETTLEMENT_REQUIRED"|"RENEWAL_SWITCH_ACCEPTANCE_REQUIRED"|"FREE_ENTITLEMENT_NOT_ACTIVE"|"UPGRADE_CONFIRMATION_READY"|"UPGRADE_EXECUTABLE_QUOTE_UNAVAILABLE"|"DOWNGRADE_CONFIRMATION_READY";
}>;

/** Preview, never an invoice, entitlement, grant or mutation. No estimate of the
 * immediate payment is invented from monthly prices. Free allowance is not approved. */
export function projectV1PlanChangeReview(input:Readonly<{
  current:ReviewedBuilderPackage; target:PlanChangeTarget; plans:readonly ReviewedBuilderPackage[];
  periodEnd:Date; now:Date;
}>):PlanChangeReview {
  const {current,target,plans,periodEnd,now}=input;
  if (!isPlanChangeTarget(target) || current.key===target || !Number.isFinite(now.getTime()) ||
      !Number.isFinite(periodEnd.getTime()) || periodEnd<=now ||
      !plans.some(p=>p.key===current.key && p.priceId===current.priceId)) throw Error("BUILDER_PLAN_CHANGE_INVALID");
  const next=plans.find(p=>p.key===target);
  if(target!=="free" && (!next || next.currency!==current.currency || next.unitAmountMinor===current.unitAmountMinor))
    throw Error("BUILDER_PLAN_CHANGE_INVALID");
  const upgrade=Boolean(next && next.unitAmountMinor>current.unitAmountMinor);
  if(next){
    const rank=["basic","intermediate","advanced"];
    const upward=rank.indexOf(next.key)>rank.indexOf(current.key);
    const creditIncrease=BigInt(next.monthlyCreditUnits)>BigInt(current.monthlyCreditUnits);
    const storageIncrease=BigInt(next.nativeStorageBytes)>BigInt(current.nativeStorageBytes);
    if(upgrade!==upward||creditIncrease!==upward||storageIncrease!==upward||next.monthlyCreditUnits===current.monthlyCreditUnits||next.nativeStorageBytes===current.nativeStorageBytes)throw Error("BUILDER_PLAN_CHANGE_INVALID");
  }
  return {current:current.key,target,direction:upgrade?"upgrade":"downgrade",
    timing:upgrade?"after_verified_upgrade_payment":"period_end",currentPeriodEnd:periodEnd.toISOString(),
    currency:current.currency,currentMonthlyAmountMinor:current.unitAmountMinor,targetMonthlyAmountMinor:next?.unitAmountMinor??0,
    targetMonthlyCredits:next?.monthlyCredits??null,targetStorageBytes:next?.nativeStorageBytes??null,confirmationEnabled:false,
    blocker:target==="free"?"FREE_ENTITLEMENT_NOT_ACTIVE":upgrade?"UPGRADE_PRORATION_SETTLEMENT_REQUIRED":"RENEWAL_SWITCH_ACCEPTANCE_REQUIRED"};
}

/** Only a server-verified executable quote and explicit test flag enable confirmation. */
export function projectV1UpgradeConfirmation(review:PlanChangeReview,executable:boolean,enabled:boolean):PlanChangeReview {
 if(review.direction!=="upgrade"||!enabled)return review;
 const ready=executable&&Boolean(review.upgradeProration);
 return {...review,confirmationEnabled:ready,blocker:ready?"UPGRADE_CONFIRMATION_READY":"UPGRADE_EXECUTABLE_QUOTE_UNAVAILABLE"};
}

export type ScheduledPlanChange = Readonly<{kind:"scheduled";current:ReviewedBuilderPackage["key"];target:ReviewedBuilderPackage["key"];effectiveAt:string;nextAmountMinor:number;currency:string}>;
export type PendingUpgradePayment = Readonly<{kind:"pending_payment";current:ReviewedBuilderPackage["key"];target:ReviewedBuilderPackage["key"];amountMinor:number;currency:string;expiresAt:string;paymentUrl:string}>;
export type ScheduledCancellation = Readonly<{kind:"cancellation_scheduled";current:ReviewedBuilderPackage["key"];effectiveAt:string}>;
export type ScheduleStatus = ScheduledPlanChange | ScheduledCancellation | PendingUpgradePayment | Readonly<{kind:"none"}>;

/** Only after current paid-period, provider identity and catalog verification.
 * A detached schedule alone proves nothing: require exact period-end cancellation. */
export function projectVerifiedPeriodEndCancellation(input:{current:ReviewedBuilderPackage["key"];periodEnd:number;remote:{cancelAt:string|null;cancelAtPeriodEnd:boolean};subscription:{cancel_at:number|null;cancel_at_period_end:boolean;schedule:unknown;pending_update:unknown}}):ScheduledCancellation|null {
 const {current,periodEnd,remote,subscription:s}=input;
 if(!remote.cancelAt&&!remote.cancelAtPeriodEnd&&s.cancel_at===null&&!s.cancel_at_period_end)return null;
 const effectiveAt=new Date(periodEnd*1000).toISOString();
 if(s.schedule!==null||s.pending_update!==null||remote.cancelAtPeriodEnd!==s.cancel_at_period_end||
    remote.cancelAt!==(s.cancel_at===null?null:new Date(s.cancel_at*1000).toISOString())||
    (s.cancel_at!==null&&s.cancel_at!==periodEnd)||(!s.cancel_at_period_end&&s.cancel_at!==periodEnd))throw Error("BUILDER_PLAN_CHANGE_CANCELLATION_UNVERIFIED");
 return {kind:"cancellation_scheduled",current,effectiveAt};
}
export function paidDowngradeTarget(current:unknown,target:unknown):boolean {
 const ranks=["basic","intermediate","advanced"];
 return typeof current==="string"&&typeof target==="string"&&ranks.indexOf(target)>=0&&ranks.indexOf(current)>ranks.indexOf(target);
}
export function v1DowngradeConfirmationAllowed(env:Readonly<Record<string,string|undefined>>):boolean {
 return env.ZOEBUILD_V1_TEST_DOWNGRADE_CONFIRM==="1"&&env.ZOEBUILD_V1_TEST_UPGRADE_CONFIRM!=="1";
}
export function builderDowngradeConfirmationAllowed(userId:string,env:Readonly<Record<string,string|undefined>>):boolean {
 return Boolean(builderPlanChangeRevision(userId,env))&&(env.NODE_ENV==="production"||v1DowngradeConfirmationAllowed(env));
}
export function projectV1DowngradeConfirmation(review:PlanChangeReview,eligible:boolean,enabled:boolean):PlanChangeReview {
 if(!enabled||!eligible||review.direction!=="downgrade"||!paidDowngradeTarget(review.current,review.target))return review;
 return {...review,confirmationEnabled:true,blocker:"DOWNGRADE_CONFIRMATION_READY"};
}
