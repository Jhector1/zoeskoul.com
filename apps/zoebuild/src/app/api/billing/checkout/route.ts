import {delegateBilling} from "@zoeskoul/platform-server/payment";
import {NextResponse} from "next/server";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {startBuilderPlatformCheckout,cancelBuilderPendingCheckout} from "@/lib/billing/platformStripeProvider";
import {isTrustedBillingMutation,billingLocale} from "@zoeskoul/platform-server/billing/platformBillingRequest";
import {isPlatformCheckoutAttemptId} from "@zoeskoul/platform-server/billing/platformCheckoutReservation";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const MAX_BODY=2048;
function json(body:Record<string,unknown>,status=200){return NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});}
/** ZoeBuild SaaS Checkout only; no generated-store customer/order/payment routes. */
export async function POST(request:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("zoebuild","billing/checkout",request);
    if(delegated)return delegated;
  }
 const configuredOrigin = process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN?.trim();
 if (!isTrustedBillingMutation(request, configuredOrigin))
  return json({error:"ZoeBuild billing request origin does not match the app URL. Check your browser URL and NEXT_PUBLIC_ZOEBUILD_ORIGIN.",
    code:"BILLING_ORIGIN_MISMATCH"},403);
 let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
 try { access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true}); }
 catch { return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503); }
 if(!access.userId)return json({error:"Unauthorized"},401);
 let body:unknown;
 try{
  const raw=await request.text();
  if(new TextEncoder().encode(raw).length>MAX_BODY)return json({error:"Request too large"},413);
  body=JSON.parse(raw);
 }catch{return json({error:"Invalid JSON"},400);}
 if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"Invalid request"},400);
 const payload=body as Record<string,unknown>;
 if(payload.action==="cancel"){
  if(!isPlatformCheckoutAttemptId(payload.checkoutAttemptId)||Object.keys(payload).some(k=>k!=="action"&&k!=="checkoutAttemptId"))return json({error:"Invalid cancellation request"},400);
  try{
   const cancelled=await cancelBuilderPendingCheckout({userId:access.userId,checkoutAttemptId:payload.checkoutAttemptId});
   return cancelled?json({cancelled:true}):json({code:"CHECKOUT_CANCEL_UNCONFIRMED",error:"Checkout cannot be safely cancelled. Refresh billing."},409);
  }catch{return json({code:"CHECKOUT_CANCEL_UNCONFIRMED",error:"Checkout outcome unavailable. Refresh billing before retrying."},503);}
 }
 if(payload.action!==undefined|| (payload.replacePendingAttemptId!==undefined&&!isPlatformCheckoutAttemptId(payload.replacePendingAttemptId)))return json({error:"Invalid billing action"},400);
 if(typeof payload.priceId!=="string"||!/^price_[A-Za-z0-9_]+$/.test(payload.priceId)||
    !isPlatformCheckoutAttemptId(payload.checkoutAttemptId))return json({error:"Invalid billing selection"},400);
 const locale=billingLocale(payload.locale);
 try{
  const out=await startBuilderPlatformCheckout({userId:access.userId,
    priceId:payload.priceId,checkoutAttemptId:payload.checkoutAttemptId,locale,
    ...(typeof payload.replacePendingAttemptId==="string"?{replacePendingAttemptId:payload.replacePendingAttemptId}:{})});
  if(out.kind==="created"||out.kind==="resumed")return json({url:out.url,resumed:out.kind==="resumed"});
  if(out.kind==="missing_user")return json({error:"Account unavailable",code:"ACCOUNT_NOT_FOUND"},404);
  if(out.kind==="already_subscribed")return json({error:"Builder subscription already exists",code:"SUBSCRIPTION_ALREADY_ACTIVE"},409);
  if(out.kind==="completed")return json({error:"Checkout completed; subscription confirming",code:"CHECKOUT_RECONCILING"},409);
  return json({error:"An earlier checkout must be resolved",code:out.kind==="stale"?"CHECKOUT_ATTEMPT_EXPIRED":"CHECKOUT_ALREADY_IN_PROGRESS"},409);
 }catch(error){
  if(error instanceof Error&&error.message==="BUILDER_V1_DRAFT_CHECKOUT_DISABLED")return json({error:"Plan not yet available",code:"BUILDER_V1_DRAFT_CHECKOUT_DISABLED"},409);
  if(error instanceof Error&&error.message==="BILLING_PRODUCT_PRICE_NOT_ALLOWED")return json({error:"Plan not available"},400);
  return json({error:"Checkout unavailable; retry the same attempt",code:"CHECKOUT_UNAVAILABLE"},503);
 }
}
