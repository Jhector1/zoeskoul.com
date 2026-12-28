import {delegateBilling} from "@zoeskoul/platform-server/payment";
import {requireAdmin} from "@/lib/admin/requireAdmin";
import {auth} from "@/lib/auth";
import {prisma} from "@/lib/prisma";
import {appCorsJson,appCorsPreflight,applyAppCorsHeaders,isAppMutationOriginAllowed} from "@/lib/http/appCors";
import {readLimitedHandoffJson} from "@/lib/auth/buildHandoffBody";
import {verifyBuilderPolicyPublicationDatabase} from "@/lib/billing/builderPlatformDatabaseIdentity";
import {reconcileHistoricalBuilderRefund} from "@/lib/billing/zoeBuildAiCreditStripeRisk.server";
export const runtime="nodejs";
export const dynamic="force-dynamic";
function json(req:Request,body:Record<string,unknown>,status=200){return appCorsJson(req,body,{status});}
export function OPTIONS(req:Request){return appCorsPreflight(req);}
export async function POST(req:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("web","admin/builder-plans/refund-recovery",req);
    if(delegated)return delegated;
  }
 if(!isAppMutationOriginAllowed(req))return json(req,{error:"Forbidden"},403);
 const denied=await requireAdmin(req);if(denied)return applyAppCorsHeaders(req,denied);
 if(req.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return json(req,{error:"JSON required"},415);
 const actorId=(await auth())?.user?.id;
 if(typeof actorId!=="string"||!actorId.trim()||actorId.length>160)return json(req,{error:"Authenticated operator required"},403);
 const body=await readLimitedHandoffJson(req,1024);
 if(!body||Object.keys(body).length!==3||body.confirm!=="reconcile-existing-refund"||
    typeof body.userId!=="string"||!body.userId.trim()||body.userId.length>160||
    typeof body.eventId!=="string"||!/^evt_[A-Za-z0-9_]{1,150}$/.test(body.eventId))return json(req,{error:"Invalid recovery request"},400);
 const {userId,eventId}=body;
 try{
  if(!await verifyBuilderPolicyPublicationDatabase(prisma))return json(req,{error:"Platform database identity could not be verified"},403);
  // Internal operational log; the ledger retains original immutable provider evidence.
  console.info("BUILDER_REFUND_REPLAY_REQUEST",{actorId,userId,eventId});
  const result=await reconcileHistoricalBuilderRefund({userId,eventId});
  console.info("BUILDER_REFUND_REPLAY_RESULT",{actorId,userId,eventId,kind:result.kind});
  return json(req,result,result.kind==="frozen"?202:200);
 }catch(e){
  const code=e instanceof Error&&"code" in e?e.code:e instanceof Error?e.message:null;
  if(code==="BUILDER_REFUND_REPLAY_CONFLICT"||code==="BUILDER_REFUND_REPLAY_NOT_FULL"||code==="STRIPE_HISTORICAL_REFUND_REPLAY_CONFLICT")
    return json(req,{error:"Refund recovery requires current verified matching evidence",code},409);
  return json(req,{error:"Refund recovery unavailable. Check current billing before retrying."},503);
 }
}
