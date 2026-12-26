import {createHash} from "node:crypto";
import type {ZoeBuildOperationalBillingReview} from "./productionAiBillingReadiness";
import type {ZoeBuildPublishedPriceReview} from "./publishedModelPriceReviews";
import type {ZoeBuildVerifiedAttemptPolicy} from "./verifiedAiCreditReservationPolicy";

export const operations=["freePlan","paidPlan","freeEdit","paidEdit","conversation"] as const;
export const verifierId="zoebuild-provider-check-v1";
export const controlFields=["providerAccountRegion","creditConversionEconomics","verifiedFundingAndReversals",
  "uncertainChargeReconciliation","generationAndEditRouteEnforcement","billingOperationsAndAudit"] as const;
export type VerificationPolicy={
  authorizedOperations:readonly string[];
  sourceUrl:string; verifierId:string; contextTokens:number; intervalHours?:number;
  maxUnverifiedHours:number; exposureUsdNano:string; accountKeySha256:string;
  controls:Record<typeof controlFields[number],{scopeSha256:string;evidenceSha256:string}>;
};
export type Verification={
  policy:VerificationPolicy; approvalSha256:string;
  lastSuccess:null|{observedAt:string;sourceSha256:string;verifierId:string;approvalSha256:string};
  outcome:"verified"|"unavailable"|"ambiguous"|"changed"|"revoked"|"controls_changed"|"pending";
  attemptedAt:string|null; degradedSince:string|null;
};
const HOUR=3600000;
const digest=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const iso=(v:unknown):v is string=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const exact=(o:unknown,keys:readonly string[])=>!!o&&typeof o==="object"&&!Array.isArray(o)&&
  Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
function deny(code="AI_BILLING_VERIFICATION_INVALID"):never {throw Error(code);}
function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([key,v])=>[key,canonical(v)]));
  return value;
}
export function approvalDigest(profile:ZoeBuildVerifiedAttemptPolicy,review:ZoeBuildPublishedPriceReview,
  ops:ZoeBuildOperationalBillingReview,policy:VerificationPolicy){
  const {verification:_,...operations}=ops;
  // Machine observations never rewrite the original human sign-offs or the price ID.
  return createHash("sha256").update(JSON.stringify(canonical({profile,review,operations,policy}))).digest("hex");
}

export function validateVerification(profile:ZoeBuildVerifiedAttemptPolicy,review:ZoeBuildPublishedPriceReview,
  ops:ZoeBuildOperationalBillingReview){
  const v=ops.verification;
  if(!v)return deny("AI_BILLING_CONTINUITY_NOT_APPROVED");
  if(!exact(v,["policy","approvalSha256","lastSuccess","outcome","attemptedAt","degradedSince"]))return deny();
  const p=v.policy;
  if(!p||!exact(p,["authorizedOperations","sourceUrl","verifierId","contextTokens","maxUnverifiedHours","exposureUsdNano",
    "accountKeySha256","controls",...(p.intervalHours===undefined?[]:["intervalHours"])]))return deny();
  if(!Array.isArray(p.authorizedOperations)||!p.authorizedOperations.length||
    new Set(p.authorizedOperations).size!==p.authorizedOperations.length||
    p.authorizedOperations.some(name=>!operations.includes(name)))return deny();
  const interval=p.intervalHours??24;
  if(!Number.isSafeInteger(interval)||interval<1||interval>168||!Number.isSafeInteger(p.maxUnverifiedHours)||
    p.maxUnverifiedHours<=interval||p.maxUnverifiedHours>8760||typeof p.exposureUsdNano!=="string"||
    !/^[1-9]\d{0,17}$/.test(p.exposureUsdNano)||!Number.isSafeInteger(p.contextTokens)||
    p.contextTokens<Math.max(profile.maxCombinedInputTokens+profile.maxBillableOutputTokens,review.maximumModelOutputTokens)||
    !digest(p.accountKeySha256)||p.verifierId!==verifierId||!exact(p.controls,controlFields))return deny();
  const hosts=ops.provider==="openai"?["api.openai.com","developers.openai.com","platform.openai.com"]:
    ["api.deepseek.com","api-docs.deepseek.com"];
  if(typeof p.sourceUrl!=="string"||!/^https:\/\/[a-z.-]+\/[a-zA-Z0-9_./-]{1,400}$/.test(p.sourceUrl)||
    !hosts.includes(p.sourceUrl.split("/")[2]!)||p.sourceUrl.includes(".."))return deny();
  for(const field of controlFields){
    const c=p.controls[field];
    if(!exact(c,["scopeSha256","evidenceSha256"])||!digest(c.scopeSha256)||!digest(c.evidenceSha256))return deny();
  }
  if(v.approvalSha256!==approvalDigest(profile,review,ops,p))return deny("AI_BILLING_TERMS_CHANGED");
  if(!["verified","unavailable","ambiguous","changed","revoked","controls_changed","pending"].includes(v.outcome)||
    (v.attemptedAt!==null&&!iso(v.attemptedAt))||(v.degradedSince!==null&&!iso(v.degradedSince)))return deny();
  const s=v.lastSuccess;
  if(s!==null&&(!exact(s,["observedAt","sourceSha256","verifierId","approvalSha256"])||!iso(s.observedAt)||
    !digest(s.sourceSha256)||s.approvalSha256!==v.approvalSha256||s.verifierId!==verifierId||
    !v.attemptedAt||s.observedAt>v.attemptedAt||s.observedAt<ops.reviewedAt||s.observedAt<review.observedAt||s.observedAt<profile.evidence.verifiedAt))return deny();
  if(v.outcome==="verified"&&(!s||s.observedAt!==v.attemptedAt||v.degradedSince!==null))return deny();
  if(v.outcome==="unavailable"&&(!v.degradedSince||!v.attemptedAt||v.degradedSince>v.attemptedAt||
    (s&&v.degradedSince<s.observedAt)))return deny();
  return v;
}

export function verificationWindow(v:Verification,at:Date){
  const last=v.lastSuccess?.observedAt;
  const interval=(v.policy.intervalHours??24)*HOUR;
  const stopped=["changed","ambiguous","controls_changed","revoked"].includes(v.outcome);
  const due=last?Date.parse(last)+interval:0;
  const end=last?Date.parse(last)+v.policy.maxUnverifiedHours*HOUR:0;
  const start=Math.min(due,v.degradedSince?Date.parse(v.degradedSince):Infinity);
  const now=at.getTime();
  const reason=!Number.isFinite(now)||(v.attemptedAt&&Date.parse(v.attemptedAt)>now)?"AI_BILLING_VERIFICATION_INVALID":
    v.outcome==="revoked"?"AI_BILLING_APPROVAL_REVOKED":v.outcome==="changed"?"AI_BILLING_TERMS_CHANGED":
    v.outcome==="controls_changed"?"AI_BILLING_CONTROL_REVIEW_REQUIRED":v.outcome==="ambiguous"?"AI_BILLING_SOURCE_AMBIGUOUS":
    !last||v.outcome==="pending"?"AI_BILLING_VERIFICATION_REQUIRED":now>=end?"AI_BILLING_CONTINUITY_EXPIRED":null;
  return {reason,mode:reason?"blocked":now>=start?"degraded":"verified",start,end,due,
    warning:now>=due-interval/5,next:!stopped&&v.attemptedAt?Date.parse(v.attemptedAt)+interval:0};
}

export function requireVerification(ops:ZoeBuildOperationalBillingReview,at:Date){
  const v=ops.verification;
  if(!v)return deny("AI_BILLING_CONTINUITY_NOT_APPROVED");
  const window=verificationWindow(v,at);
  if(window.reason)return deny(window.reason);
  return {v,window};
}

/** These measurements can invalidate authorization. They never grant it. */
export function assertRuntimeScope(ops:ZoeBuildOperationalBillingReview,key:string){
  const p=ops.verification!.policy;
  if(createHash("sha256").update(key.trim()).digest("hex")!==p.accountKeySha256)
    return deny("AI_BILLING_ACCOUNT_CHANGED");
  if(changedControls(p,ops.provider).length)
    return deny("AI_BILLING_CONTROL_REVIEW_REQUIRED");
}

export function changedControls(p:VerificationPolicy,name:string){
  try{
    const actual=JSON.parse(process.env["ZOEBUILD_"+name.toUpperCase()+"_CONTROL_DIGESTS"]??"");
    if(exact(actual,controlFields))return controlFields.filter(field=>actual[field]!==p.controls[field].scopeSha256);
  }catch { /* missing or malformed measurements require review */ }
  return controlFields;
}
