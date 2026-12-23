import {NextResponse} from "next/server";
import {BuildAccessError,getBuildProjectCommand} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {createPrismaBuildProjectReader} from "@/lib/build/readBuildProjects";
import {generationReservationKey} from "@/lib/build/generationFundingIdentity";
import {requireZoeAiBillingOperationId,ZoeAiOperationIdentityError} from "@/lib/build/aiBillingOperationIdentity";

export const runtime="nodejs";
export const dynamic="force-dynamic";
function reply(value:Record<string,unknown>,status=200){
 const response=NextResponse.json(value,{status});response.headers.set("Cache-Control","no-store");return response;
}
/** Read-only evidence: never retires browser IDs, releases holds, or replays AI. */
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
 try{access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});}
 catch{return reply({ok:false,code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
 if(!access.userId)return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);
 const {buildProjectId}=await ctx.params;
 const original=new URL(req.url).searchParams.get("operationId");
 let keys:string[];
 const labels=new Map<string,{purpose:"intent"|"edit"|"answer";stepIndex:number|null;funding:"free_generation"|"paid"}>();
 try{
  for(const purpose of ["intent","edit","answer"] as const){
   const operation=`${requireZoeAiBillingOperationId({supplied:original,purpose,projectId:buildProjectId})}:${purpose}`;
   // Include the historical single-call key AND the existing 12 agent-step keys.
   const steps=purpose==="edit"?[null,...Array.from({length:12},(_,i)=>i)]:[null];
   for(const stepIndex of steps){
    const base=operation+(stepIndex===null?"":`:step:${stepIndex}`);
    for(const funding of ["paid","free_generation"] as const){
     const key=generationReservationKey(access.userId,base,funding==="free_generation"?funding:undefined);
     labels.set(key,{purpose,stepIndex,funding});
    }
   }
  }
  keys=[...labels.keys()];
 }catch(error){if(error instanceof ZoeAiOperationIdentityError)return reply({ok:false,code:"AI_ATTEMPT_ID_INVALID"},400);throw error;}
 try{
  const allowed=await rateLimit(`zoebuild-attempt-audit:${access.userId}:${buildProjectId}`,{
    bucket:"zoebuild-attempt-audit",limit:36,window:"1 h"}).catch(()=>null);
  if(!allowed)return reply({ok:false,code:"BUILD_SERVICE_UNAVAILABLE"},503);
  if(!allowed.ok)return reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
  const project=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma,{allowUncommitted:true,metadataOnly:true})});
  if(!project)return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
  // Owner-scoped cumulative ordinal; bound each evidence query, never dispatch.
  const checkpoint=await prisma.zoeBuildAgentCheckpoint.findFirst({
    where:{userId:access.userId,buildProjectId,operationId:requireZoeAiBillingOperationId({supplied:original,purpose:"edit",projectId:buildProjectId})},
    select:{nextStep:true},
  });
  const nextStep=checkpoint?.nextStep??0;
  const end=Math.max(12,Math.min(2_147_483_647,nextStep+12));
  const start=Math.max(12,end-120);
  const partial=start>12;
  const operation=`${requireZoeAiBillingOperationId({supplied:original,purpose:"edit",projectId:buildProjectId})}:edit`;
  for(let stepIndex=start;stepIndex<end;stepIndex++){
    const base=`${operation}:step:${stepIndex}`;
    for(const funding of ["paid","free_generation"] as const){
      const key=generationReservationKey(access.userId,base,funding==="free_generation"?funding:undefined);
      labels.set(key,{purpose:"edit",stepIndex,funding});
    }
  }
  keys=[...labels.keys()];
  const reservations=await prisma.aiCreditReservation.findMany({
    where:{userId:access.userId,idempotencyKey:{in:keys}},
    select:{idempotencyKey:true,status:true,maximumUnits:true,settledUnits:true,
      providerRequest:{select:{providerResponseId:true,receiptRecordedAt:true,receiptPricingVersionId:true,receiptCostUsdNano:true,receiptUsageSha256:true}},
      recoverableResult:{select:{expiresAt:true}},
      reconciliationCase:{select:{id:true}}},take:keys.length,
  });
  // Absence does NOT establish that an in-flight request or unmetered model
  // call never happened. A terminal set does not recover the original output.
  const state=reservations.some(row=>row.status==="reserved")?"held":
    partial?"partial":reservations.length>0?"terminal":"unrecorded";
  const now=Date.now();
  const operations=reservations.map(row=>({
    ...labels.get(row.idempotencyKey)!,status:row.status,
    maximumUnits:row.maximumUnits.toString(),settledUnits:row.settledUnits.toString(),
    providerBound:row.providerRequest!==null,
    providerResponseRecorded:Boolean(row.providerRequest?.providerResponseId),
    pricedReceiptRecorded:Boolean(row.providerRequest?.receiptRecordedAt && row.providerRequest.receiptPricingVersionId && row.providerRequest.receiptCostUsdNano && row.providerRequest.receiptUsageSha256),
    result:row.recoverableResult===null?"missing":row.recoverableResult.expiresAt.getTime()<=now?"expired":"present",
    reconciliationCase:row.reconciliationCase!==null,
  })).sort((a,b)=>a.purpose.localeCompare(b.purpose)||(a.stepIndex??-1)-(b.stepIndex??-1)||a.funding.localeCompare(b.funding));
  // These are evidence flags, not permission to settle, release or dispatch.
  return reply({ok:true,state,operations,...(partial?{coverage:"partial",auditedStepStart:start,auditedStepEndExclusive:end}:{})});
 }catch(error){
  if(error instanceof BuildAccessError)return reply({ok:false,code:error.code},403);
  console.error("[ZoeBuild attempt audit] read failed",{code:error instanceof Error?error.name:"UnknownError"});
  return reply({ok:false,code:"AI_ATTEMPT_AUDIT_UNAVAILABLE"},503);
 }
}
