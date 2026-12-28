import {delegateBilling} from "@zoeskoul/platform-server/payment";
import {NextResponse} from "next/server";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {cancelBuilderSubscriptionImmediately} from "@/lib/billing/platformStripeProvider";
import {isTrustedBillingMutation} from "@zoeskoul/platform-server/billing/platformBillingRequest";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(request:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("zoebuild","billing/subscription/cancel",request);
    if(delegated)return delegated;
  }
 if(!isTrustedBillingMutation(request,process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN?.trim()))return json({code:"BILLING_ORIGIN_MISMATCH"},403);
 let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
 try{access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});}catch{return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
 if(!access.userId)return json({code:"BUILD_AUTH_REQUIRED"},401);
 if(access.supportActor)return json({code:"BUILDER_CANCEL_OWNER_REQUIRED"},403);
 let body:unknown;
 try{const raw=await request.text();if(new TextEncoder().encode(raw).length>1024)return json({code:"REQUEST_TOO_LARGE"},413);body=JSON.parse(raw);}catch{return json({code:"BUILDER_CANCEL_REVIEW_INVALID"},400);}
 if(!body||typeof body!=="object"||Array.isArray(body))return json({code:"BUILDER_CANCEL_REVIEW_INVALID"},400);
 const p=body as Record<string,unknown>;
 if(Object.keys(p).sort().join(",")!=="binding,confirm"||p.confirm!==true||typeof p.binding!=="string"||! /^[a-f0-9]{64}$/.test(p.binding))return json({code:"BUILDER_CANCEL_REVIEW_INVALID"},400);
 try{return json(await cancelBuilderSubscriptionImmediately(access.userId,p.binding),202);}
 catch(error){
   const code=error instanceof Error?error.message:"";
   if(code==="BUILDER_CANCEL_REVIEW_STALE"||code==="BUILDER_CANCEL_BILLING_PENDING")return json({code},409);
   // Never infer a failed cancellation from transport failure. Recheck Stripe.
   return json({code:"BUILDER_CANCEL_CHECK_STATUS_NO_RETRY"},409);
 }
}
