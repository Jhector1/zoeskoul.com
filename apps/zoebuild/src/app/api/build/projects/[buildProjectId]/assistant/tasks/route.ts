import {prepareCompatibleProject} from "@zoeskoul/build-preparation";
import {prepareTanstackReviewedEdit} from "@/lib/build/zoeTanstackEditProposal";
import {unchangedCompatibilityRejection,canRetryVerificationOnly,verificationRetryDraftDigest} from "@/lib/build/zoeVerificationRetryPolicy";
import {pendingShopifyContentApproval,readShopifyApprovalReceipt,shopifyApprovalScopes,shopifyApprovalFileRequest,readShopifyApprovalAsset,matchesShopifyApprovalSource} from "@/lib/build/zoeShopifyApproval";
import {shopifyAgentPreviewRoutingMatches} from "@/lib/build/zoeShopifyDiscoveryTool";
import {observeShopifyOwnerDiscovery} from "@/lib/commerce/shopifyOwnerContent";
import {executeShopifyOwnerMutation} from "@/lib/commerce/shopifyOwnerMutationExecution";
import {ShopifyMutationJournalError} from "@/lib/commerce/shopifyMutationJournal";
import {requireShopifyOAuthOwnedStore} from "@/lib/commerce/shopifyOAuthRouteAccess";
import {createBuildSecretStore} from "@zoeskoul/platform-server/security/buildSecretStore";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {readBoundedRequestBody} from "@/lib/commerce/readBoundedRequestBody";
import {readOwnedAgentCommitOutcome} from "@/lib/build/zoeAgentCommitOutcome";
import {readRetainedGenerationReauthorization} from "@/lib/build/zoeRetainedGenerationAuthority";
import {readZoeAgentExecution} from "@/lib/build/zoeAgentExecution";
import {readOwnedInitialBuildGeneration} from "@/lib/build/initialBuildGenerationAuthority";
import type {InitialBuildGeneration} from "@/lib/build/initialBuildGenerationContract";
import {acquireZoeTaskWatch,createZoeTaskWatchResponse,ZOE_TASK_WATCH_CONNECTIONS_PER_HOUR} from "@/lib/build/zoeTaskWatch";
import {ZOE_TASK_STATUS_READS_PER_HOUR} from "@/lib/build/zoeSavedGenerationTasks";
import {NextResponse} from "next/server";
import {ZOE_AGENT_MAX_NEXT_STEP} from "@/lib/build/zoeAgentStepBudget";
import {BuildAccessError,getBuildProjectCommand} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {createPrismaBuildProjectReader} from "@/lib/build/readBuildProjects";
import {discardOwnedCheckpoint,listOwnedZoeAgentCheckpoints,readOwnedZoeAgentCheckpoint,readProviderRecoveryConsent} from "@/lib/build/zoeAgentCheckpointStore";
import {requireZoeAiBillingOperationId,ZoeAiOperationIdentityError} from "@/lib/build/aiBillingOperationIdentity";
export const runtime="nodejs";
export const dynamic="force-dynamic";
function reply(data:Record<string,unknown>,status=200){const res=NextResponse.json(data,{status});res.headers.set("Cache-Control","private, no-store");res.headers.set("X-Content-Type-Options","nosniff");return res;}
/** Drafts remain readable even without generation credits. Owner only. */
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
  let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
  try{access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});}catch{return reply({ok:false,code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
  if(!access.userId)return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);
  const {buildProjectId}=await ctx.params;
  try{
    const query=new URL(req.url).searchParams,id=query.get("operationId"),watch=query.get("watch")==="1"&&id===null;
    const bucket=watch?"zoebuild-agent-task-watch":id===null?"zoebuild-agent-task-status":"zoebuild-agent-tasks";
    const limited=await rateLimit(`${bucket}:${access.userId}:${buildProjectId}`,{bucket,limit:watch?ZOE_TASK_WATCH_CONNECTIONS_PER_HOUR:id===null?ZOE_TASK_STATUS_READS_PER_HOUR:60,window:"1 h"}).catch(()=>null);
    if(!limited)return reply({ok:false,code:"BUILD_SERVICE_UNAVAILABLE"},503);
    if(!limited.ok){
      const response=reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
      response.headers.set("Retry-After",String(Math.max(1,Math.ceil((limited.resetMs-Date.now())/1000))));
      return response;
    }
    const project=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma,{allowUncommitted:true,metadataOnly:true})});
    if(!project||project.status==="archived")return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    const scope={client:prisma,userId:access.userId,buildProjectId};
    if(id!==null){
      const operationId=requireZoeAiBillingOperationId({supplied:id,purpose:"edit",projectId:buildProjectId});
      const committed=await readOwnedAgentCommitOutcome({client:prisma,ownerId:access.userId,buildProjectId,operationId});
      if(committed)return reply({ok:true,commit:{sourceVersion:committed.outcome.sourceVersion,productionBuild:committed.outcome.sourceWarning?"not-run":"passed",...(committed.outcome.sourceWarning?{sourceWarning:committed.outcome.sourceWarning}:{}),...(committed.outcome.verification?{verification:committed.outcome.verification}:{}),nativeMediaApplied:committed.outcome.nativeMediaApplied}});
      const owned=await readOwnedZoeAgentCheckpoint({...scope,operationId});
      if(!owned)return reply({ok:false,code:"AGENT_CHECKPOINT_NOT_FOUND"},404);
      const state=owned.draft.state;
      if(query.get("approvalPending")==="1")return reply({ok:true,approvalPending:!!pendingShopifyContentApproval(state)});
      if(query.get("shopifyApproval")==="1"){
        if(query.size!==2||req.headers.get("sec-fetch-site")!=="same-origin")return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
        const write=pendingShopifyContentApproval(state);
        if(!write)return reply({ok:true,approval:null});
        if(owned.sourceVersion!==project.sourceVersion)return reply({ok:false,code:"AGENT_CHECKPOINT_CONFLICT"},409);
        const target=await requireShopifyOAuthOwnedStore(prisma,req,buildProjectId);
        const observed=await observeShopifyOwnerDiscovery(prisma,{buildProjectId,storeId:target,secretStore:createBuildSecretStore({prisma})});
        if(observed.binding!==state.shopifyDiscoveryBinding||observed.hostname!==write.shop||!shopifyApprovalScopes(write).every(s=>observed.scopes.includes(s))||!await shopifyAgentPreviewRoutingMatches(prisma,buildProjectId,target,observed.connectionId))return reply({ok:false,code:"SHOPIFY_CONTENT_TARGET_CHANGED"},409);
        const receipt=await readShopifyApprovalReceipt(prisma,{buildProjectId,storeId:target,actorUserId:access.userId,binding:observed.binding},write);
        const media=write.method==="files.publish"?write.asset:null;
        // Historical receipts are readable even if the original asset was later removed.
        if(write.method==="files.publish"&&!receipt){const current=await readShopifyApprovalAsset(prisma,{buildProjectId,actorUserId:access.userId},shopifyApprovalFileRequest(write));if(!current||JSON.stringify(current.asset)!==JSON.stringify(write.asset))return reply({ok:false,code:"SHOPIFY_APPROVAL_CHANGED"},409);}
        const fresh=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
        const latest=await readOwnedZoeAgentCheckpoint({...scope,operationId});
        if(fresh.userId!==access.userId||await requireShopifyOAuthOwnedStore(prisma,req,buildProjectId)!==target||latest?.contentSha256!==owned.contentSha256||!await shopifyAgentPreviewRoutingMatches(prisma,buildProjectId,target,observed.connectionId)||(await observeShopifyOwnerDiscovery(prisma,{buildProjectId,storeId:target,secretStore:createBuildSecretStore({prisma})})).binding!==observed.binding)return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
        return reply({ok:true,approval:{checkpointSha256:owned.contentSha256,sourceVersion:owned.sourceVersion,write:{method:write.method,shop:write.shop,input:write.input},media,receipt}});
      }
      if(query.get("review")==="1"){
        if(query.size!==3||req.headers.get("sec-fetch-site")!=="same-origin"||owned.sourceVersion!==project.sourceVersion||project.stackId!=="tanstack-start-v1"||state.sourceScope!==undefined||state.phase!=="proposal-ready"||query.get("checkpointSha256")!==owned.contentSha256||!state.proposalSummary||!state.stagedEdits.length||(await readZoeAgentExecution(scope)).state!=="idle")return reply({ok:false,code:"AGENT_CHECKPOINT_CONFLICT"},409);
        // Only the explicit proposal inspection needs the full saved source.
        const full=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma,{allowUncommitted:true})});
        if(!full||full.status==="archived"||full.sourceVersion!==project.sourceVersion)return reply({ok:false,code:"AGENT_CHECKPOINT_CONFLICT"},409);
        const proposal=prepareTanstackReviewedEdit({workspace:prepareCompatibleProject(full.workspace,project.sourceVersion,project.stackId).workspace,baseVersion:project.sourceVersion,requestedPage:owned.draft.requestedPage,summary:state.proposalSummary,drafts:state.stagedEdits,fullyInspectedPaths:state.fullyReadPaths,verification:state.verifiedCandidate});
        return reply({ok:true,proposal:{...proposal,savedTaskId:id}});
      }
      if(query.get("resumeMetadata")==="1"){
        const recovery=project.status==="draft"&&owned.sourceVersion===project.sourceVersion?await readProviderRecoveryConsent(prisma,{userId:access.userId,operationId,draft:owned.draft}):null;
        const unchanged=owned.sourceVersion>0&&owned.sourceVersion===project.sourceVersion?unchangedCompatibilityRejection(state):null;
        return reply({ok:true,resume:{...(unchanged?{unchanged}:{}),checkpointSha256:owned.contentSha256,sourceVersion:owned.sourceVersion,sourceScope:state.sourceScope==="standalone-draft"?"standalone-draft":"ordinary",...(owned.draft.savedRepair?{savedRepair:true}:{}),...(canRetryVerificationOnly(state)?{verificationCheckpointSha256:owned.contentSha256}:{}),...(recovery?{providerRecovery:{nextStep:recovery.nextStep,draftSha256:recovery.draftSha256}}:{})}});
      }
      const actionCounts:Record<string,number>={};
      for(const item of state.observations)actionCounts[item.action]=(actionCounts[item.action]??0)+1;
      const diagnostics=state.observations.slice(-24).map(item=>{
        const data=item.response && typeof item.response==="object"?item.response as Record<string,unknown>:{};
        const code=(value:unknown)=>typeof value==="string"&&/^[A-Z][A-Z0-9_]{1,99}$/.test(value)?value:null;
        return {action:item.action,code:code(data.code),reason:code(data.reason),error:code(data.error)};
      });
      const latestVerification=state.observations.filter(item=>typeof item.arguments.draftSha256==="string").at(-1);
      const verificationCode=latestVerification?.response && typeof latestVerification.response==="object" ? (latestVerification.response as Record<string,unknown>).code : null;
      const evidence={
        ...(state.verificationInterruption?{outcome:"verification-blocked"}:{}),
        retainedVerification:state.verifiedCandidate?{
          outcome:state.verifiedCandidate.outcome,browserFailure:state.verifiedCandidate.runtimeSmoke?.state==="failed"?state.verifiedCandidate.runtimeSmoke.browserQuality:undefined,
          sourceVersion:state.verifiedCandidate.sourceVersion,verifiedAt:state.verifiedCandidate.commitBinding?.verifiedAt,
          browser:state.verifiedCandidate.browser,runtime:state.verifiedCandidate.runtimeSmoke?.state,
        }:null,
        verificationPause:state.verificationPause??null,verificationInterruption:state.verificationInterruption??null,
        functionalPlanCorrectionCount:state.browserPlanCorrections?.length??0,latestVerification:latestVerification?{action:latestVerification.action,code:typeof verificationCode==="string"&&/^[A-Z][A-Z0-9_]{1,99}$/.test(verificationCode)?verificationCode:null}:null,nextStep:state.nextStep,phase:state.phase,stagedFileCount:state.stagedEdits.length,
        fullyReadFiles:state.fullyReadPaths.length,actionCounts,recentActions:diagnostics,
        draftSha256:verificationRetryDraftDigest(state)};
      if(new URL(req.url).searchParams.get("diagnostics")==="1")return reply({ok:true,evidence,commit:null});
      const response=reply({ok:true,draft:{sourceVersion:owned.sourceVersion,files:state.stagedEdits},evidence,commit:null});
      response.headers.set("Content-Disposition",`attachment; filename="zoebuild-working-draft-${owned.sourceVersion===0?"initial":`v${owned.sourceVersion}`}.json"`);
      return response;
    }
    const prefix=`zb:edit:${buildProjectId}:`;
    const taskRows=async(sourceVersion:number)=>(await listOwnedZoeAgentCheckpoints(scope)).map(row=>({id:row.operationId.slice(prefix.length),sourceVersion:row.sourceVersion,
      nextStep:row.nextStep,phase:row.phase,stagedFileCount:row.stagedFileCount,updatedAt:row.updatedAt.toISOString(),
      resumable:row.sourceVersion===sourceVersion&&(row.phase==="proposal-ready"||row.phase==="verification-pending"||row.phase==="media-pending"||row.nextStep<ZOE_AGENT_MAX_NEXT_STEP)}));
    const initialRequest=async(sourceVersion:number,execution:Awaited<ReturnType<typeof readZoeAgentExecution>>):Promise<{initialGeneration:InitialBuildGeneration|null;initialQueued:boolean;applicationRequested:boolean}>=>{
      if(sourceVersion!==0)return {initialGeneration:null,initialQueued:false,applicationRequested:true};
      const receipt=await readOwnedInitialBuildGeneration(prisma,{ownerId:scope.userId,buildProjectId,codeProjectId:project.codeProjectId},prisma);
      return {initialGeneration:execution.state==="idle"?receipt?.queued??receipt?.retry??null:null,
        initialQueued:execution.state==="idle"&&!!receipt?.queued,applicationRequested:receipt?.applicationRequested===true};
    };
    const recoveryTarget=(sourceVersion:number,execution:Awaited<ReturnType<typeof readZoeAgentExecution>>)=>execution.state==="running"&&execution.stage!=="queued"&&execution.continuationRequested&&execution.executionId?readRetainedGenerationReauthorization(prisma,{userId:scope.userId,projectId:buildProjectId,executionId:execution.executionId,sourceVersion}):Promise.resolve(null);
    const snapshot=(sourceVersion:number,tasks:Awaited<ReturnType<typeof taskRows>>,execution:Awaited<ReturnType<typeof readZoeAgentExecution>>,initial:Awaited<ReturnType<typeof initialRequest>>,reauthorization:Awaited<ReturnType<typeof recoveryTarget>>)=>({ok:true,tasks,sourceVersion,...initial,...("working" in execution?{working:execution.working}:{}),executionState:execution.state,executionId:execution.executionId,executionContinuationRequested:execution.continuationRequested,executionAutoApplyRequested:execution.autoApplyRequested,executionRevision:execution.revision,executionStage:execution.stage,reauthorization});
    if(watch){
      const release=acquireZoeTaskWatch(`${access.userId}:${buildProjectId}`);
      if(!release){const response=reply({ok:false,code:"BUILD_RATE_LIMITED"},429);response.headers.set("Retry-After","15");return response;}
      let cached:Awaited<ReturnType<typeof taskRows>>=[],cachedAt=0,cachedKey:string|null=null,cachedInitial:Awaited<ReturnType<typeof initialRequest>>={initialGeneration:null,initialQueued:false,applicationRequested:false},cachedReauthorization:Awaited<ReturnType<typeof recoveryTarget>>=null;
      return createZoeTaskWatchResponse({signal:req.signal,release,read:async()=>{
        const owned=await prisma.buildProject.findFirst({where:{id:buildProjectId,status:{not:"archived"},codeProject:{ownerId:scope.userId,archivedAt:null}},select:{codeProject:{select:{currentVersion:true}}}});
        if(!owned)return null;
        const sourceVersion=owned.codeProject.currentVersion;
        const execution=await readZoeAgentExecution(scope),executionKey=JSON.stringify([sourceVersion,execution.state,execution.revision]);
        if(executionKey!==cachedKey||Date.now()-cachedAt>=12_000){cached=await taskRows(sourceVersion);cachedInitial=await initialRequest(sourceVersion,execution);cachedReauthorization=await recoveryTarget(sourceVersion,execution);cachedKey=executionKey;cachedAt=Date.now();}
        const key=JSON.stringify([executionKey,cachedReauthorization,cachedInitial.applicationRequested]);
        return {key,active:execution.state!=="idle",payload:snapshot(sourceVersion,cached,execution,cachedInitial,cachedReauthorization)};
      }});
    }
    const execution=await readZoeAgentExecution(scope);
    return reply(snapshot(project.sourceVersion,await taskRows(project.sourceVersion),execution,await initialRequest(project.sourceVersion,execution),await recoveryTarget(project.sourceVersion,execution)));
  }catch(error){if(error instanceof ZoeAiOperationIdentityError)return reply({ok:false,code:error.code},400);
    if(error instanceof BuildAccessError)return reply({ok:false,code:error.code},403);
    return reply({ok:false,code:"AGENT_CHECKPOINT_UNAVAILABLE"},503);}
}

/** Approve only a previously persisted exact AI proposal. Browser never supplies content. */
export async function PATCH(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 if(req.headers.get("sec-fetch-site")!=="same-origin"||!process.env.APP_ORIGIN||req.headers.get("origin")!==process.env.APP_ORIGIN||!enforceSameOriginPost(req)||req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
 try{
  const {buildProjectId}=await ctx.params;
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  const userId=access.userId;if(!userId)return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);
  const body=await readBoundedRequestBody(req,4096);if(!body)return reply({ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},413);
  let value:Record<string,unknown>;try{value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body));}catch{return reply({ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},400);}
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="checkpointSha256,confirmed,confirmedShop,operationId"||value.confirmed!==true||typeof value.confirmedShop!=="string"||typeof value.checkpointSha256!=="string"||! /^[a-f0-9]{64}$/.test(value.checkpointSha256)||typeof value.operationId!=="string")return reply({ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},400);
  const operationId=requireZoeAiBillingOperationId({supplied:value.operationId,purpose:"edit",projectId:buildProjectId});
  const budget=await rateLimit(`zoebuild-shopify-agent-approval:${buildProjectId}:${userId}`,{bucket:"zoebuild-shopify-agent-approval",limit:30,window:"1 h"});if(!budget.ok)return reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
  const storeId=await requireShopifyOAuthOwnedStore(prisma,req,buildProjectId);
  const taskScope={client:prisma,userId,buildProjectId,operationId};
  const owned=await readOwnedZoeAgentCheckpoint(taskScope);
  const write=owned&&pendingShopifyContentApproval(owned.draft.state),binding=owned?.draft.state.shopifyDiscoveryBinding;
  if(!owned||!write||!binding||owned.contentSha256!==value.checkpointSha256||write.shop!==value.confirmedShop)return reply({ok:false,code:"SHOPIFY_APPROVAL_CHANGED"},409);
  const observed=await observeShopifyOwnerDiscovery(prisma,{buildProjectId,storeId,secretStore:createBuildSecretStore({prisma})});
  if(observed.binding!==binding||observed.hostname!==write.shop||!shopifyApprovalScopes(write).every(s=>observed.scopes.includes(s)))return reply({ok:false,code:"SHOPIFY_APPROVAL_CHANGED"},409);
  const authorize=async()=>{
   const fresh=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});if(fresh.userId!==userId||await requireShopifyOAuthOwnedStore(prisma,req,buildProjectId)!==storeId)return false;
   if((await readZoeAgentExecution({client:prisma,userId,buildProjectId})).state!=="idle"||!await shopifyAgentPreviewRoutingMatches(prisma,buildProjectId,storeId,observed.connectionId))return false;
   const project=await prisma.buildProject.findFirst({where:{id:buildProjectId,status:{not:"archived"},codeProject:{ownerId:userId,currentVersion:owned.sourceVersion,archivedAt:null}},select:{id:true}});if(!project)return false;
   const latest=await readOwnedZoeAgentCheckpoint(taskScope);return latest?.contentSha256===owned.contentSha256&&latest.sourceVersion===owned.sourceVersion;
  };
  if(!await authorize())return reply({ok:false,code:"SHOPIFY_APPROVAL_CHANGED"},409);
  const mutationScope={buildProjectId,storeId,actorUserId:userId,secretStore:createBuildSecretStore({prisma}),authorize,expectedBinding:binding,clientId:process.env.ZOEBUILD_SHOPIFY_CLIENT_ID,clientSecret:process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET};
  if(write.method==="files.publish"){
   const file=shopifyApprovalFileRequest(write);
   const prior=await readShopifyApprovalReceipt(prisma,{buildProjectId,storeId,actorUserId:userId,binding},write);
   // Never re-read or retransmit private bytes for a confirmed or unresolved operation.
   if(prior){if(!await authorize()||(await observeShopifyOwnerDiscovery(prisma,mutationScope)).binding!==binding)return reply({ok:false,code:"SHOPIFY_APPROVAL_CHANGED"},409);return prior.state==="confirmed"?reply({ok:true,operationId:prior.operationId,replayed:true,result:prior.result}):reply({ok:false,code:"SHOPIFY_OPERATION_RECONCILIATION_REQUIRED",operationId:prior.operationId},409);}
   const budget=await rateLimit(`zoebuild-shopify-file:${buildProjectId}:${storeId}`,{bucket:"zoebuild-shopify-file",limit:20,window:"1 h"});if(!budget.ok)return reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
   const {readOwnedShopifyPublishSource}=await import("@/lib/commerce/shopifyOwnedMediaSource");
   const current=await readShopifyApprovalAsset(prisma,{buildProjectId,actorUserId:userId},file);if(!current||JSON.stringify(current.asset)!==JSON.stringify(write.asset))return reply({ok:false,code:"SHOPIFY_APPROVAL_CHANGED"},409);
   const ownedSource=await readOwnedShopifyPublishSource(req,buildProjectId,file.input.assetId,userId);
   if(!ownedSource)return reply({ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
   const {source}=ownedSource;
   if(!matchesShopifyApprovalSource(write,source))return reply({ok:false,code:"SHOPIFY_APPROVAL_CHANGED"},409);
   const authorizeFile=async()=>{if(!await authorize())return false;const fresh=await readShopifyApprovalAsset(prisma,{buildProjectId,actorUserId:userId},file);return !!fresh&&JSON.stringify(fresh.asset)===JSON.stringify(write.asset);};
   const result=await executeShopifyOwnerMutation(prisma,{...mutationScope,authorize:authorizeFile},{write:file,source});
   return reply({ok:true,...result});
  }
  const result=await executeShopifyOwnerMutation(prisma,mutationScope,{write});
  return reply({ok:true,...result});
 }catch(error){if(error instanceof ShopifyMutationJournalError)return reply({ok:false,code:error.code,operationId:error.operationId},error.code==="SHOPIFY_OPERATION_JOURNAL_UNAVAILABLE"?503:409);if(error instanceof ZoeAiOperationIdentityError)return reply({ok:false,code:error.code},400);const code=error instanceof Error?error.message:"";return reply({ok:false,code:["SHOPIFY_CONTENT_SCOPE_REQUIRED","SHOPIFY_CONTENT_TARGET_CHANGED"].includes(code)?code:"SHOPIFY_APPROVAL_UNAVAILABLE"},409);}
}

export async function DELETE(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 if(req.headers.get("sec-fetch-site")!=="same-origin"||!process.env.APP_ORIGIN||req.headers.get("origin")!==process.env.APP_ORIGIN||!enforceSameOriginPost(req)||req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
 try{
  const {buildProjectId}=await ctx.params;
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  const userId=access.userId;if(!userId)return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);

  const body=await readBoundedRequestBody(req,512);
  const invalid=()=>reply({ok:false,code:"AGENT_CHECKPOINT_INVALID"},400);
  if(!body)return invalid();
  let value:Record<string,unknown>;
  try{value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body));}catch{return invalid();}
  if(!value||Object.keys(value).sort().join(",")!=="checkpointSha256,confirmed,operationId"||value.confirmed!==true||
    typeof value.checkpointSha256!=="string"||!/^[a-f0-9]{64}$/.test(value.checkpointSha256)||typeof value.operationId!=="string")return invalid();
  const operationId=requireZoeAiBillingOperationId({supplied:value.operationId,purpose:"edit",projectId:buildProjectId});
  const budget=await rateLimit(`zoebuild-agent-discard:${buildProjectId}:${userId}`,{bucket:"zoebuild-agent-discard",limit:30,window:"1 h"});
  if(!budget.ok)return reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
  const project=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma,{allowUncommitted:true,metadataOnly:true})});
  if(!project||project.status!=="draft")return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
  return await discardOwnedCheckpoint({client:prisma,userId,buildProjectId,operationId,checkpointSha256:value.checkpointSha256})?
    reply({ok:true,discarded:true}):reply({ok:false,code:"AGENT_CHECKPOINT_CONFLICT"},409);
 }catch(error){
  return error instanceof ZoeAiOperationIdentityError?reply({ok:false,code:"AGENT_CHECKPOINT_INVALID"},400):reply({ok:false,code:"BUILD_SERVICE_UNAVAILABLE"},503);
 }
}
