import {delegateBilling} from "@zoeskoul/platform-server/payment";
import {NextResponse} from "next/server";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {readBuilderV1PlanChangeReview} from "@/lib/billing/platformStripeProvider";
import {isPlanChangeTarget,builderPlanChangeRevision} from "@/lib/billing/v1PlanChangeReview";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});
export async function GET(request:Request) {
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("zoebuild","billing/plan-change/review",request);
    if(delegated)return delegated;
  }
  let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
  try { access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true}); }
  catch { return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503); }
  if(!access.userId)return json({code:"BUILD_AUTH_REQUIRED"},401);
  if(!builderPlanChangeRevision(access.userId,process.env))return json({code:"BUILDER_PLAN_CHANGE_UNAVAILABLE"},503);
  const query=new URL(request.url).searchParams;
  const targets=query.getAll("target");
  if(targets.length!==1 || !isPlanChangeTarget(targets[0]) || [...query.keys()].some(k=>k!=="target"))
    return json({code:"BUILDER_PLAN_CHANGE_INVALID"},400);
  try{return json(await readBuilderV1PlanChangeReview(access.userId,targets[0]));}
  catch {return json({code:"BUILDER_PLAN_CHANGE_REVIEW_UNAVAILABLE"},409);}
}
