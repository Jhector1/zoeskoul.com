import {delegateBilling} from "@zoeskoul/platform-server/payment";
import {NextResponse} from "next/server";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {readBuilderV1ScheduleStatus,scheduleBuilderV1Downgrade} from "@/lib/billing/platformStripeProvider";
import {isPlanChangeTarget,paidDowngradeTarget,builderDowngradeConfirmationAllowed,builderPlanChangeRevision} from "@/lib/billing/v1PlanChangeReview";
import {isTrustedBillingMutation} from "@zoeskoul/platform-server/billing/platformBillingRequest";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});
async function authority(request:Request){
 try{
  const access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});
  if(!access.userId)return {ok:false,error:json({code:"BUILD_AUTH_REQUIRED"},401)} as const;
  if(!builderPlanChangeRevision(access.userId,process.env))return {ok:false,error:json({code:"BUILDER_DOWNGRADE_UNAVAILABLE"},503)} as const;
  return {ok:true,userId:access.userId} as const;
 }catch{return {ok:false,error:json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503)} as const;}
}
export async function GET(request:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("zoebuild","billing/plan-change/schedule",request);
    if(delegated)return delegated;
  }
 const a=await authority(request);if(!a.ok)return a.error;
 if(new URL(request.url).search)return json({code:"BUILDER_DOWNGRADE_REQUEST_INVALID"},400);
 try{return json(await readBuilderV1ScheduleStatus(a.userId));}
 catch{return json({code:"BUILDER_DOWNGRADE_STATUS_UNAVAILABLE"},409);}
}
export async function POST(request:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("zoebuild","billing/plan-change/schedule",request);
    if(delegated)return delegated;
  }
 if(!isTrustedBillingMutation(request,process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN?.trim()))return json({code:"BILLING_ORIGIN_MISMATCH"},403);
 const a=await authority(request);if(!a.ok)return a.error;
 if(!builderDowngradeConfirmationAllowed(a.userId,process.env))return json({code:"BUILDER_DOWNGRADE_UNAVAILABLE"},503);
 let body:unknown;
 try{const raw=await request.text();if(new TextEncoder().encode(raw).length>1024)return json({code:"REQUEST_TOO_LARGE"},413);body=JSON.parse(raw);}catch{return json({code:"BUILDER_DOWNGRADE_REQUEST_INVALID"},400);}
 if(!body||typeof body!=="object"||Array.isArray(body))return json({code:"BUILDER_DOWNGRADE_REQUEST_INVALID"},400);
 const p=body as Record<string,unknown>;
 if(Object.keys(p).sort().join(",")!==(process.env.NODE_ENV==="production"?"current,monthlyAmountMinor,periodEnd,reviewBinding,target":"current,monthlyAmountMinor,periodEnd,target")||(process.env.NODE_ENV==="production"&&(typeof p.reviewBinding!=="string"||! /^[a-f0-9]{64}$/.test(p.reviewBinding)))||!isPlanChangeTarget(p.current)||!isPlanChangeTarget(p.target)||!paidDowngradeTarget(p.current,p.target)||typeof p.monthlyAmountMinor!=="number"||!Number.isSafeInteger(p.monthlyAmountMinor)||p.monthlyAmountMinor<=0||typeof p.periodEnd!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/.test(p.periodEnd)||!Number.isFinite(Date.parse(p.periodEnd)))return json({code:"BUILDER_DOWNGRADE_REQUEST_INVALID"},400);
 try{
  const result=await scheduleBuilderV1Downgrade({userId:a.userId,target:p.target,expectedCurrent:p.current,expectedPeriodEnd:p.periodEnd,expectedMonthlyMinor:p.monthlyAmountMinor,...(typeof p.reviewBinding==="string"?{reviewBinding:p.reviewBinding}:{})});
  // No raw Stripe IDs in the public response.
  return json({kind:result.kind,current:result.current,target:result.target,effectiveAt:result.effectiveAt,nextAmountMinor:result.nextAmountMinor,currency:"usd"},202);
 }catch{return json({code:"BUILDER_DOWNGRADE_CHECK_STATUS_NO_RETRY"},409);}
}
