import "server-only";
import {resolveZoeBuildOrigins} from "@/lib/appOrigins";
import {readBoundedRequestBody} from "@/lib/commerce/readBoundedRequestBody";
import {loadCurrentBuildAccessSnapshot} from "./currentBuildAccess";
import {generationSessionHash} from "./zoeDurableGenerationGrant";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {authorizeV1FreeTextOperation} from "@/lib/billing/v1FreeWebsitePlanningAdmission";
import {checkV1CapabilityScope,readV1CapabilityScope} from "@/lib/billing/v1FeatureAccess";
import {resolveBuildAccess} from "@zoeskoul/build-application";
import {isZoeOperationUuid,requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import {readRetainedResumeCommand,resumeSavedGenerationCommand} from "./zoeRetainedResumeCommand";
import {generationSubmissionRowId,GENERATION_SUBMISSION_KIND} from "./zoeGenerationSubmissionJournal";
import {initialGenerationIdentity,INITIAL_GENERATION_KIND} from "./initialBuildGenerationAuthority";
import {enqueueZoeGenerationSubmission,ZoeGenerationSubmissionError} from "./zoeGenerationSubmission";
import {reauthorizeRetainedGeneration,ZoeRetainedGenerationError} from "./zoeRetainedGenerationAuthority";
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const version=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<1_000_000_000;
const uuid=(v:unknown):v is string=>isZoeOperationUuid(v)&&v===v.toLowerCase();
const response=(status:number,body:Record<string,unknown>)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
/** Durable command admission only. No intent, provider, Runner or edit execution
 * is called by this HTTP handler. The saved-source queue is the sole submission
 * journal. Clients must retain the same UUID if the receipt is lost. */
export async function submitZoeGenerationCommand(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
  try{
    if(req.method!=="POST"||req.headers.get("sec-fetch-site")!=="same-origin"||req.headers.get("origin")!==new URL(resolveZoeBuildOrigins().zoebuildOrigin).origin||!enforceSameOriginPost(req)||req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return response(403,{ok:false,code:"BUILD_FORBIDDEN"});
    const {buildProjectId}=await ctx.params;
    if(!/^[A-Za-z0-9_-]{1,48}$/.test(buildProjectId))return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
    const bytes=await readBoundedRequestBody(req,24*1024+1024);
    if(!bytes)return response(413,{ok:false,code:"BUILD_REQUEST_TOO_LARGE"});
    let body:unknown;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});}
    if(!record(body)||!uuid(body.operationId)||!version(body.sourceVersion))return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
    if(body.command==="submit"){
      if(Object.keys(body).sort().join(",")!=="body,clientTurnId,command,operationId,sourceVersion"||!uuid(body.clientTurnId)||!record(body.body))return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
    }else if(body.command==="resume_saved"){
      if(Object.keys(body).sort().join(",")!==(body.approvalOnly===true?"approvalOnly,autoApplyVerified,checkpointSha256,command,confirmed,executionId,operationId,sourceVersion,upgradeExistingMedia":"autoApplyVerified,checkpointSha256,command,confirmed,executionId,operationId,sourceVersion,upgradeExistingMedia")||(body.approvalOnly===true&&(body.autoApplyVerified!==true||body.upgradeExistingMedia!==false||body.sourceVersion===0))||body.confirmed!==true||!uuid(body.executionId)||body.executionId===body.operationId||typeof body.autoApplyVerified!=="boolean"||typeof body.upgradeExistingMedia!=="boolean"||typeof body.checkpointSha256!=="string"||!/^[a-f0-9]{64}$/.test(body.checkpointSha256))return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
    }else if(body.command==="retry_verification"){
      if(Object.keys(body).sort().join(",")!=="autoApplyVerified,checkpointSha256,command,confirmed,operationId,sourceVersion"||body.confirmed!==true||typeof body.autoApplyVerified!=="boolean"||typeof body.checkpointSha256!=="string"||!/^[a-f0-9]{64}$/.test(body.checkpointSha256))return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
    }else if(body.command==="recover_provider"){
      if(Object.keys(body).sort().join(",")!=="autoApplyVerified,command,confirmed,draftSha256,nextStep,operationId,sourceVersion"||body.confirmed!==true||typeof body.autoApplyVerified!=="boolean"||typeof body.nextStep!=="number"||!Number.isSafeInteger(body.nextStep)||body.nextStep<1||body.nextStep>=2147483647||typeof body.draftSha256!=="string"||! /^[a-f0-9]{64}$/.test(body.draftSha256))return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
    }else if(body.command==="retry_initial"){
      if(Object.keys(body).sort().join(",")!=="command,confirmed,executionId,operationId,sourceVersion"||body.confirmed!==true||body.sourceVersion!==0||!uuid(body.executionId)||body.executionId===body.operationId)return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
    }else if(body.command==="reauthorize"){
      if(Object.keys(body).sort().join(",")!=="command,confirmed,executionId,operationId,sourceVersion"||body.confirmed!==true||!uuid(body.executionId))return response(400,{ok:false,code:"GENERATION_REAUTHORIZATION_INVALID"});
    }else return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
    let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
    try{access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});}catch{return response(503,{ok:false,code:"SESSION_AUTHORITY_UNAVAILABLE"});}
    const userId=access.userId,sessionHash=generationSessionHash(req);
    if(!userId||!sessionHash)return response(401,{ok:false,code:"BUILD_AUTH_REQUIRED"});
    const authority=await readGenerationAuthority(prisma,{userId,sessionHash});
    if(authority!=="active")return response(authority==="revoked"?403:409,{ok:false,code:authority==="revoked"?"GENERATION_REAUTHORIZATION_REVOKED":"GENERATION_REAUTHORIZATION_REQUIRED"});
    const limited=await rateLimit(`zoebuild-generation-command:${userId}`,{bucket:"zoebuild-generation-command",limit:12,window:"1 m"});
    if(!limited.ok){const r=response(429,{ok:false,code:"BUILD_RATE_LIMITED"});r.headers.set("Retry-After",String(Math.max(1,Math.ceil((limited.resetMs-Date.now())/1000))));return r;}
    const editCommand=body.command==="reauthorize"||body.command==="recover_provider"||body.command==="retry_verification"||body.command==="resume_saved"||(body.command==="submit"&&record(body.body)&&body.body.savedRepair!==undefined);
    const funding=access.entitlements.length===0?"free_generation" as const:"paid" as const;
    if(body.command==="resume_saved"&&body.approvalOnly!==true){
      const wallet=await prisma.aiCreditWallet.findUnique({where:{userId},select:{riskFrozenAt:true}});
      if(wallet?.riskFrozenAt)return response(403,{ok:false,code:"AI_CREDIT_WALLET_RISK_FROZEN"});
    }
    if(editCommand&&funding==="free_generation"){
      const permission=await authorizeV1FreeTextOperation(access,"edit");
      if(permission.kind==="denied")return response(permission.status,{ok:false,code:permission.code});
    }else if(editCommand){
      const scope=await readV1CapabilityScope(userId);
      const denial=checkV1CapabilityScope(scope,"ai_edit");
      if(denial)return response(denial.status,{ok:false,code:denial.code});
      if(!resolveBuildAccess(access).canEditWithAi)return response(403,{ok:false,code:"BUILD_AI_EDIT_NOT_ENTITLED"});
    }
    // Only authenticated server identity and funding enter the journal.
    const common={userId,projectId:buildProjectId,sessionHash,funding,sourceVersion:body.sourceVersion,operationUuid:body.operationId};
    if(body.command==="submit"&&uuid(body.clientTurnId))return response(202,{ok:true,receipt:await enqueueZoeGenerationSubmission(prisma,{...common,clientTurnId:body.clientTurnId,body:body.body})});
    if(body.command==="reauthorize"&&uuid(body.executionId))return response(202,{ok:true,receipt:await reauthorizeRetainedGeneration(prisma,{...common,executionId:body.executionId})});
    if(body.command==="resume_saved"&&uuid(body.executionId)&&typeof body.checkpointSha256==="string"&&typeof body.autoApplyVerified==="boolean"&&typeof body.upgradeExistingMedia==="boolean")return response(202,{ok:true,receipt:await resumeSavedGenerationCommand(prisma,{...common,executionId:body.executionId,checkpointSha256:body.checkpointSha256,autoApplyVerified:body.autoApplyVerified,upgradeExistingMedia:body.upgradeExistingMedia,...(body.approvalOnly===true?{approvalOnly:true as const}:{})})});
    if(body.command==="retry_verification"&&typeof body.checkpointSha256==="string"&&typeof body.autoApplyVerified==="boolean"){
      const {retrySavedVerification}=await import("./zoeVerificationRetry");
      return response(202,{ok:true,receipt:await retrySavedVerification(prisma,{...common,checkpointSha256:body.checkpointSha256,autoApplyVerified:body.autoApplyVerified})});
    }
    if(body.command==="recover_provider"&&typeof body.nextStep==="number"&&typeof body.draftSha256==="string"&&typeof body.autoApplyVerified==="boolean"){
      const {recoverInterruptedProviderStep}=await import("./zoeInterruptedProviderRecovery");
      return response(202,{ok:true,receipt:await recoverInterruptedProviderStep(prisma,{...common,autoApplyVerified:body.autoApplyVerified,consent:{nextStep:body.nextStep,draftSha256:body.draftSha256,acknowledgeUnresolvedHold:true}})});
    }
    if(body.command==="retry_initial"&&uuid(body.executionId)){
      const {retryInitialGeneration}=await import("./zoeInitialGenerationRetry");
      return response(202,{ok:true,receipt:await retryInitialGeneration(prisma,{...common,executionId:body.executionId})});
    }
    return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
  }catch(error){
    if(error instanceof ZoeGenerationSubmissionError||error instanceof ZoeRetainedGenerationError)return response(error.code.endsWith("_INVALID")?400:409,{ok:false,code:error.code});
    return response(503,{ok:false,code:"GENERATION_COMMAND_UNAVAILABLE"});
  }
}

/** An authenticated receipt lookup is observation only. The original queue's
 * succeeded status means handed off, not that the application was saved. */
export async function readZoeGenerationCommandReceipt(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 try{
  if(req.method!=="GET"||req.headers.get("sec-fetch-site")!=="same-origin")return response(403,{ok:false,code:"BUILD_FORBIDDEN"});
  const {buildProjectId}=await ctx.params;
  const q=new URL(req.url).searchParams,command=q.get("command"),operationUuid=q.get("operationId"),executionId=q.get("executionId"),rawVersion=q.get("sourceVersion");
  const sourceVersion=Number(rawVersion);
  if(q.size!==4||!["submit","resume_saved"].includes(command??"")||!uuid(operationUuid)||!uuid(executionId)||rawVersion!==String(sourceVersion)||!version(sourceVersion)||!/^[A-Za-z0-9_-]{1,48}$/.test(buildProjectId)||(command==="submit"&&executionId!==operationUuid)||(command==="resume_saved"&&executionId===operationUuid))return response(400,{ok:false,code:"GENERATION_SUBMISSION_INVALID"});
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return response(401,{ok:false,code:"BUILD_AUTH_REQUIRED"});
  const userId=access.userId,operationId=requireZoeAiBillingOperationId({supplied:operationUuid,purpose:"edit",projectId:buildProjectId});
  const limited=await rateLimit(`zoebuild-generation-receipt:${userId}:${buildProjectId}`,{bucket:"zoebuild-generation-receipt",limit:120,window:"1 h"});
  if(!limited.ok)return response(429,{ok:false,code:"BUILD_RATE_LIMITED"});
  if(command==="resume_saved"){
    const receipt=await readRetainedResumeCommand(prisma,{rowId:executionId,userId,projectId:buildProjectId,operationId,sourceVersion});
    return receipt?response(200,{ok:true,receipt:{executionId,state:"accepted",admissionStatus:receipt.status}}):response(404,{ok:false,code:"GENERATION_RECEIPT_NOT_FOUND"});
  }
  const initial=sourceVersion===0;
  const rowId=initial?initialGenerationIdentity(userId,{operationId:operationUuid,prompt:""}).runId:generationSubmissionRowId(userId,buildProjectId,operationId);
  const kind=initial?INITIAL_GENERATION_KIND:GENERATION_SUBMISSION_KIND;
  const metaOperation=initial?operationUuid:operationId;
  const rows=await prisma.$queryRaw<Array<{status:string}>>`SELECT r.status::text AS status FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE r.id=${rowId} AND b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND r.operation='generate' AND r.provider=${kind} AND r.meta->>'kind'=${kind} AND r.meta->>'userId'=${userId} AND r.meta->>'operationId'=${metaOperation} AND r.meta->>'sourceVersion'=${String(sourceVersion)} AND (${!initial} OR r.meta ? 'submissionSha256')`;
  if(rows.length!==1)return response(404,{ok:false,code:"GENERATION_RECEIPT_NOT_FOUND"});
  const status=rows[0]!.status;
  return response(200,{ok:true,receipt:{executionId,submissionStatus:status==="succeeded"?"admitted":status}});
 }catch{return response(503,{ok:false,code:"GENERATION_COMMAND_UNAVAILABLE"});}
}
