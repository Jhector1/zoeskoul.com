import {delegateBilling} from "@zoeskoul/platform-server/payment";
import {NextResponse} from "next/server";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {confirmBuilderV1Upgrade} from "@/lib/billing/platformStripeProvider";
import {isPlanChangeTarget,builderUpgradeConfirmationAllowed} from "@/lib/billing/v1PlanChangeReview";
import {isTrustedBillingMutation} from "@zoeskoul/platform-server/billing/platformBillingRequest";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});
/** The server recomputes the quote and reserves the immutable command before
 * dispatch. This endpoint never settles an invoice and never retries a charge. */
export async function POST(request:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("zoebuild","billing/plan-change/confirm",request);
    if(delegated)return delegated;
  }
 if(!isTrustedBillingMutation(request,process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN?.trim()))return json({code:"BILLING_ORIGIN_MISMATCH"},403);
 let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
 try{access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});}catch{return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
 if(!access.userId)return json({code:"BUILD_AUTH_REQUIRED"},401);
 if(!builderUpgradeConfirmationAllowed(access.userId,process.env))return json({code:"BUILDER_UPGRADE_CONFIRM_UNAVAILABLE"},503);
 let body:unknown;
 try{const raw=await request.text();if(new TextEncoder().encode(raw).length>1024)return json({code:"REQUEST_TOO_LARGE"},413);body=JSON.parse(raw);}catch{return json({code:"BUILDER_UPGRADE_QUOTE_INVALID"},400);}
 if(!body||typeof body!=="object"||Array.isArray(body))return json({code:"BUILDER_UPGRADE_QUOTE_INVALID"},400);
 const p=body as Record<string,unknown>;
 const ranks=["basic","intermediate","advanced"];
 if(Object.keys(p).sort().join(",")!==(process.env.NODE_ENV==="production"?"amountMinor,asOf,current,reviewBinding,target":"amountMinor,asOf,current,target")||(process.env.NODE_ENV==="production"&&(typeof p.reviewBinding!=="string"||! /^[a-f0-9]{64}$/.test(p.reviewBinding)))||!isPlanChangeTarget(p.current)||!isPlanChangeTarget(p.target)||p.current==="free"||ranks.indexOf(p.target)<=ranks.indexOf(p.current)||typeof p.amountMinor!=="number"||!Number.isSafeInteger(p.amountMinor)||p.amountMinor<=0||typeof p.asOf!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/.test(p.asOf)||!Number.isFinite(Date.parse(p.asOf)))return json({code:"BUILDER_UPGRADE_QUOTE_INVALID"},400);
 try{
  const result=await confirmBuilderV1Upgrade({userId:access.userId,expectedCurrent:p.current,target:p.target,amountMinor:p.amountMinor,asOf:p.asOf,...(typeof p.reviewBinding==="string"?{reviewBinding:p.reviewBinding}:{})});
  return json(result,202);
 }catch(error){
  // These exact errors arise before dispatch. All other errors are treated
  // as potentially dispatched; the browser must never auto-retry.
  if(error instanceof Error&&["BUILDER_UPGRADE_QUOTE_CHANGED","BUILDER_UPGRADE_QUOTE_EXPIRED","BUILDER_UPGRADE_QUOTE_INVALID"].includes(error.message))return json({code:"BUILDER_UPGRADE_QUOTE_STALE"},409);
  return json({code:"BUILDER_UPGRADE_CHECK_STATUS_NO_RETRY"},409);
 }
}
