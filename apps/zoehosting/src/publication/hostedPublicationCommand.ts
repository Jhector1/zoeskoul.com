import {currentTask} from "../authority/admission";
import {checkSelection,delegateSelection} from "../authority/delegation";
import {admissionConflict} from "./admissionConflict";
import {withHostingAdmission} from "../authority/admission";
import {hostingDatabasePrivileges} from "../authority/databasePrivileges";
import {validGeneration} from "@zoeskoul/hosting-core/identity";
import {hostedPublicationFailureCode} from "./hostedPublicationFailureEvidence";
import "server-only";
import {publicationPhaseSummary,readPublicationPhase,type PublicationPhase,parsePublicationRetry,schedulePublicationRetry,PUBLICATION_RETRY_PENDING_SUMMARY,PUBLICATION_RETRY_DELAYS_MS,type PublicationRetry,type PublicationRetryView} from "../../../zoebuild/src/lib/build/publicationProgress";
import {createHash,randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {createRegisteredProductionBuildJob,prepareCompatibleProject,inspectProjectCompatibility} from "@zoeskoul/build-preparation";
import type {BuildAccessSnapshot} from "@zoeskoul/build-application";
import type {QuickSupportActor} from "../../../zoebuild/src/lib/build/quickSupport";
import {classifyTanstackRuntimeHostRecovery,isTanstackWorkerHealthDiagnostic,isTanstackWorkerBrowserDiagnostic,type TanstackWorkerBuildExecutionResponseV1} from "@zoeskoul/build-executor-contracts";
import {openRunnerRuntimeDependencyStream} from "@zoeskoul/platform-server/server/runnerClient";
import {checkV1Feature} from "../../../zoebuild/src/lib/billing/v1FeatureAccess";
import {requireRunnerActorKey} from "../../../zoebuild/src/lib/server/runnerActorKey";
import {projectReader} from "../authority/source";
import {hasUnpublishedZoeMediaReferences} from "../../../zoebuild/src/lib/build/zoeMediaPreviewReference";
import {executeTrustedProductionBuildAtRunner} from "../../../zoebuild/src/lib/build/buildExecutorValidation";
import type {BuildPublishBundleStore} from "@zoeskoul/build-application";
import {remotePublicationStore} from "@zoeskoul/storage-client/client";
import {stageTanstackPublishArtifact,type TanstackPublishArtifactReference} from "../../../zoebuild/src/lib/build/tanstackPublishArtifact";
import {readVerifiedHostedBundle} from "./verifiedHostedBundle";
import {productionHostedConfig,productionHostedScope} from "../authority/hostedProductionPolicy";
import {reserveHostedHostname} from "../domains/hostedHostname";
import {publishFencedRelease,recoverFailedFencedRelease} from "./hostedFencedRelease";
import {retainedHostedDependencySource} from "./hostedRetainedDependencyStream";
import {publicationMutationGateAvailable} from "../../../zoebuild/src/lib/build/projectProductionRecordInsertJournal";
import {advanceHostedManagement,hostedManagementBusy} from "./hostedManagementCommand";
import {readSupersessionPredecessor} from "./hostedPublicationSupersession";
import {hostedPublicationRequiresDatabase} from "./hostedPublicationArchitecture";

const PROVIDER="zoebuild-hosted-publication-command-v1";
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const SHA=/^[a-f0-9]{64}$/;
const hash=(v:string|Uint8Array)=>createHash("sha256").update(v).digest("hex");
type Scope=Readonly<{ownerId:string;projectId:string}>;
type Meta=Scope & {kind:typeof PROVIDER;sourceVersion:number;snapshotSha256:string;operationId:string;expectedGeneration:string;supersedes?:string;automaticRetry?:PublicationRetry};
type Row={id:string;buildProjectId:string;provider:string|null;operation:string;sourceVersion:number|null;status:"queued"|"running"|"succeeded"|"failed"|"canceled";meta:unknown;errorCode:string|null;summary?:string|null};
type CommandReader=Pick<PrismaClient,"buildRun">;
function need(v:unknown):asserts v{if(!v)throw Error("HOSTED_PUBLICATION_COMMAND_DENIED");}
const commandId=(s:Scope)=>`hosted-command:${hash(s.projectId)}`;
const commandWhere=(s:Scope)=>({id:commandId(s),buildProjectId:s.projectId,provider:PROVIDER,operation:"deploy" as const});
function decode(s:Scope,row:Row):Meta{
 const m=row.meta as Partial<Meta>|null;
 need(row.id===commandId(s)&&row.buildProjectId===s.projectId&&row.provider===PROVIDER&&row.operation==="deploy"&&m&&m.kind===PROVIDER&&m.ownerId===s.ownerId&&m.projectId===s.projectId&&typeof m.sourceVersion==="number"&&Number.isSafeInteger(m.sourceVersion)&&m.sourceVersion>0&&row.sourceVersion===m.sourceVersion&&typeof m.snapshotSha256==="string"&&SHA.test(m.snapshotSha256)&&typeof m.operationId==="string"&&ID.test(m.operationId)&&validGeneration(m.expectedGeneration));
 need(m.supersedes===undefined||typeof m.supersedes==="string"&&ID.test(m.supersedes)&&m.supersedes!==m.operationId&&m.expectedGeneration==="0");
 const retry=m.automaticRetry===undefined?undefined:parsePublicationRetry(m.automaticRetry);need(m.automaticRetry===undefined||retry);
 return {kind:PROVIDER,...s,sourceVersion:m.sourceVersion,snapshotSha256:m.snapshotSha256,operationId:m.operationId,expectedGeneration:m.expectedGeneration,...(m.supersedes?{supersedes:m.supersedes}:{}),...(retry?{automaticRetry:retry}:{})};
}
function view(s:Scope,row:Row){
 const m=decode(s,row),r=m.automaticRetry;
 const pending=row.status==="failed"&&row.summary===PUBLICATION_RETRY_PENDING_SUMMARY&&r?.notBeforeMs!==undefined;
 const retry:PublicationRetryView|null=pending?{attempt:r!.count+1,maxAttempts:PUBLICATION_RETRY_DELAYS_MS.length,state:"reconciling",notBeforeMs:r!.notBeforeMs}:r?.count&&["queued","running"].includes(row.status)?{attempt:r.count,maxAttempts:PUBLICATION_RETRY_DELAYS_MS.length,state:"retrying"}:row.status==="failed"&&r?.count===PUBLICATION_RETRY_DELAYS_MS.length&&retryablePublicationBuild(row.errorCode??"")?{attempt:r.count,maxAttempts:PUBLICATION_RETRY_DELAYS_MS.length,state:"exhausted"}:null;
 return {id:row.id,sourceVersion:m.sourceVersion,status:pending?"running" as const:row.status,errorCode:pending?null:row.errorCode,phase:row.status==="running"?readPublicationPhase(row.summary):null,...(retry?{retry}:{})};
}
export async function readHostedPublicationCommand(client:CommandReader,s:Scope){
 const row=await client.buildRun.findFirst({where:commandWhere(s)});return row?view(s,row):null;
}
/** The same admission barrier protects explicit retry and the build itself.
 * A previous copied allocation must be retired before a command is replaced. */
export async function hasUnresolvedHostedPublicationAllocation(client:Pick<PrismaClient,"$queryRaw">,projectId:string){
 const rows=await client.$queryRaw<Array<{id:string}>>`SELECT id FROM "BuildResource" WHERE "buildProjectId"=${projectId} AND type='database' AND provider='zoebuild-independent-postgres-v1' AND status<>'deleted' AND config ? 'publicationOperationId' LIMIT 1`;
 return rows.length>0;
}
function selected(s:Scope){return !!productionHostedScope(s.projectId,s.ownerId,process.env);}
async function savedRequest(client:PrismaClient,s:Scope,verificationOnly=false,signal?:AbortSignal){
 need((verificationOnly||selected(s))&&!await checkV1Feature(s.ownerId,"publish"));
 const p=await projectReader(client,s.ownerId,s.projectId,signal).getOwnedBuildProject(s.ownerId,s.projectId);
 need(p?.specification&&p.stackId==="tanstack-start-v1"&&p.status!=="archived"&&p.sourceVersion>0&&!hasUnpublishedZoeMediaReferences(p.workspace));
 const request=createRegisteredProductionBuildJob({workspace:p.workspace,buildProjectId:s.projectId,specification:p.specification,sourceVersion:p.sourceVersion},{detachedTransport:true});
 const databaseRequired=hostedPublicationRequiresDatabase(p.specification.requirements.database,request.files);
 if(databaseRequired)need(!await checkV1Feature(s.ownerId,"database"));
 return {request,needsRepair:!databaseRequired&&inspectProjectCompatibility(p.workspace,p.sourceVersion,p.stackId).restore.length>0,sourceVersion:p.sourceVersion,snapshotSha256:hash(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]})),databaseRequired,commerceRequired:p.specification.requirements.commerce===true};
}
// Only closed diagnostic categories may enter a customer-visible journal.
const buildPrefix="HOSTED_PUBLICATION_PRODUCTION_BUILD_";
const buildCategories=["timeout","out-of-memory","container-terminated","filesystem-permission","disk-space","registry-network","package-resolution","dependency-state","package-integrity","nonzero-exit","container-error"] as const;
const smokeStages=["configuration","startup","ssr","health","client-assets","browser"] as const;
class PublicationBuildEvidenceError extends Error {
 constructor(readonly reason:string){super("Publication build evidence unavailable");}
}
function buildFailureCode(error:unknown){
 if(error instanceof PublicationBuildEvidenceError)return buildPrefix+error.reason;
 if(error instanceof Error&&error.message==="APP_DATABASE_PUBLICATION_OWNER_BUSY")return buildPrefix+"DATABASE_OWNER_BUSY";
 // runnerPost emits this exact closed sentinel on a lost request or response.
 // Do not classify arbitrary unconfirmed failures as retryable. Existing
 // cleanup, quiescence and source/generation CAS must precede a new attempt.
 if(error instanceof Error&&error.message==="Runner fetch failed for /build/jobs/production-build")return buildPrefix+"RUNNER_TRANSPORT_UNCONFIRMED";
 const databaseCodes={
  APP_DATABASE_PUBLICATION_RECONCILIATION_REQUIRED:"DATABASE_RECONCILIATION_REQUIRED",
  APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED:"DATABASE_MIGRATION_RECONCILIATION_REQUIRED",
  APP_DATABASE_MIGRATION_COMPLETION_UNCONFIRMED:"DATABASE_MIGRATION_COMPLETION_UNCONFIRMED",
  APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED:"DATABASE_RUNTIME_RECONCILIATION_REQUIRED",
  APP_DATABASE_VERIFICATION_DISPATCH_DENIED:"DATABASE_VERIFICATION_DISPATCH_DENIED",
 } as const;
 const databaseCode=Object.keys(databaseCodes).find(code=>(error instanceof Error&&error.message===code)||(error&&typeof error==="object"&&"code" in error&&error.code===code)) as keyof typeof databaseCodes|undefined;
 if(databaseCode)return buildPrefix+databaseCodes[databaseCode];
 if(error&&typeof error==="object"&&"buildDiagnostic" in error){
  const d=error.buildDiagnostic;
  if(d&&typeof d==="object"&&"stage" in d&&"category" in d){
   const stage=d.stage,category=buildCategories.find(c=>c===d.category);
   if((stage==="install"||stage==="build")&&category)return buildPrefix+stage.toUpperCase()+"_"+category.toUpperCase().replaceAll("-","_");
  }
 }
 if(error&&typeof error==="object"&&"code" in error){
  const code=["APP_DATABASE_PUBLICATION_AUTHORITY_TIMEOUT","BUILD_COMPILATION_REJECTED","BUILD_DEPENDENCY_INSTALL_FAILED","BUILD_RUNNER_STEP_TIMEOUT","RUNNER_VERIFICATION_IDENTITY_CONFLICT","RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED","PREVIEW_MAINTENANCE","RUNNER_RECOVERY_BUSY","RUNNER_RECOVERY_UNCONFIRMED"].find(c=>c===error.code);
  if(code)return buildPrefix+code;
 }
 if(error&&typeof error==="object"&&"status" in error&&error.status===429)return buildPrefix+"RUNNER_RATE_LIMITED";
 return buildPrefix+"UNCONFIRMED";
}
const publicationRetryableCodes=new Set([
 buildPrefix+"APP_DATABASE_PUBLICATION_AUTHORITY_TIMEOUT",
 buildPrefix+"RUNNER_RATE_LIMITED",
 buildPrefix+"RUNNER_TRANSPORT_UNCONFIRMED",
 buildPrefix+"DATABASE_OWNER_BUSY",
 buildPrefix+"PREVIEW_MAINTENANCE",
 buildPrefix+"RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED",
 buildPrefix+"DEPENDENCY_TICKET_EXPIRED",
 buildPrefix+"BUILD_RUNNER_STEP_TIMEOUT",
 buildPrefix+"INSTALL_TIMEOUT",buildPrefix+"BUILD_TIMEOUT",
 buildPrefix+"INSTALL_REGISTRY_NETWORK",buildPrefix+"BUILD_REGISTRY_NETWORK",
]);
function retryablePublicationBuild(code:string){
 if(publicationRetryableCodes.has(code))return true;
 const prefix=buildPrefix+"RUNTIME_SMOKE_";
 if(!code.startsWith(prefix))return false;
 const diagnostic=code.slice(prefix.length);
 return classifyTanstackRuntimeHostRecovery({state:"failed",stage:"browser",browserDiagnostic:diagnostic})!==null||
  classifyTanstackRuntimeHostRecovery({state:"failed",stage:"health",healthDiagnostic:diagnostic})!==null||
  (diagnostic.startsWith("SSR_TRANSPORT_")&&classifyTanstackRuntimeHostRecovery({state:"failed",stage:"ssr",ssrDiagnostic:{code:"SSR_TRANSPORT_FAILURE",stage:diagnostic.slice("SSR_TRANSPORT_".length).toLowerCase()}})!==null);
}
function verifiedExecution(response:unknown){
 if(!response||typeof response!=="object"||!("ok" in response)||response.ok!==true||!("result" in response))throw new PublicationBuildEvidenceError("RECEIPT_INVALID");
 const result=response.result;
 if(!result||typeof result!=="object"||!("artifact" in result))throw new PublicationBuildEvidenceError("RECEIPT_INVALID");
 const artifact=result.artifact;
 if(!artifact||typeof artifact!=="object"||!("type" in artifact)||artifact.type!=="node-server-bundle")throw new PublicationBuildEvidenceError("ARTIFACT_INVALID");
 if("runtimeSmoke" in result&&result.runtimeSmoke&&typeof result.runtimeSmoke==="object"&&"state" in result.runtimeSmoke&&result.runtimeSmoke.state==="failed"){
  const smoke=result.runtimeSmoke;
  const stage="stage" in smoke?smokeStages.find(s=>s===smoke.stage):undefined;
  const bound="sha256" in artifact&&typeof artifact.sha256==="string"&&SHA.test(artifact.sha256)&&"artifactSha256" in smoke&&smoke.artifactSha256===artifact.sha256;
  if(stage==="health"&&bound&&"healthDiagnostic" in smoke&&isTanstackWorkerHealthDiagnostic(smoke.healthDiagnostic))
   throw new PublicationBuildEvidenceError("RUNTIME_SMOKE_"+smoke.healthDiagnostic);
  if(stage==="ssr"&&bound&&classifyTanstackRuntimeHostRecovery(smoke)&&"ssrDiagnostic" in smoke&&smoke.ssrDiagnostic&&typeof smoke.ssrDiagnostic==="object"&&"stage" in smoke.ssrDiagnostic&&typeof smoke.ssrDiagnostic.stage==="string")
   throw new PublicationBuildEvidenceError("RUNTIME_SMOKE_SSR_TRANSPORT_"+smoke.ssrDiagnostic.stage.toUpperCase());
  if(stage==="browser"&&"browserDiagnostic" in smoke&&isTanstackWorkerBrowserDiagnostic(smoke.browserDiagnostic)&&
    (bound||!classifyTanstackRuntimeHostRecovery(smoke)))
   throw new PublicationBuildEvidenceError("RUNTIME_SMOKE_"+smoke.browserDiagnostic);
  throw new PublicationBuildEvidenceError(stage?"RUNTIME_SMOKE_"+stage.toUpperCase().replaceAll("-","_"):"RUNTIME_SMOKE_UNCONFIRMED");
 }
 return response as TanstackWorkerBuildExecutionResponseV1;
}
function dependencyTicket(execution:TanstackWorkerBuildExecutionResponseV1){
 const receipt=execution.result.runtimeDependencies,ticket=execution.result.dependencyExportTicket;
 if(!receipt)throw new PublicationBuildEvidenceError("DEPENDENCY_RECEIPT_MISSING");
 if(!ticket||!Number.isSafeInteger(ticket.expiresAtMs)||typeof ticket.signature!=="string"||ticket.signature.length===0)throw new PublicationBuildEvidenceError("DEPENDENCY_TICKET_INVALID");
 if(ticket.expiresAtMs<=Date.now())throw new PublicationBuildEvidenceError("DEPENDENCY_TICKET_EXPIRED");
 return {receipt,ticket};
}
const ownedWhere=(s:Scope,version:number)=>({id:s.projectId,stackId:"tanstack-start-v1",status:{not:"archived" as const},codeProject:{ownerId:s.ownerId,currentVersion:version,archivedAt:null}});
/** Read-only build admission, not a database credential, allocation, or
 * artifact grant. Only the current running command at the production-build
 * phase may select the saved source. Recheck the exact row and generation
 * after the potentially asynchronous source and entitlement read. */
type ActiveBuildInput=Scope & Readonly<{operationId:string;sourceVersion:number;snapshotSha256:string}>;
async function readActiveBuild(client:PrismaClient,input:ActiveBuildInput,verificationOnly:boolean){
 try{
  const s={ownerId:input.ownerId,projectId:input.projectId};
  need((verificationOnly||selected(s))&&ID.test(input.operationId)&&Number.isSafeInteger(input.sourceVersion)&&input.sourceVersion>0&&SHA.test(input.snapshotSha256));
  const where={...commandWhere(s),sourceVersion:input.sourceVersion,status:"running" as const,completedAt:null,errorCode:null,summary:publicationPhaseSummary("PRODUCTION_BUILD")};
  const row=await client.buildRun.findFirst({where});need(row);
  const meta=decode(s,row);need(meta.operationId===input.operationId&&meta.snapshotSha256===input.snapshotSha256);
  const current=async()=>{
   const project=await client.buildProject.findFirst({where:ownedWhere(s,input.sourceVersion),select:{id:true,hostedActivation:{select:{generation:true}}}});
   return !!project&&(project.hostedActivation?.generation??0n)===BigInt(meta.expectedGeneration)&&!!await client.buildRun.findFirst({where:{...where,meta:{equals:meta}},select:{id:true}});
  };
  need(await current());
  const saved=await savedRequest(client,s,verificationOnly);
  need(saved.sourceVersion===input.sourceVersion&&saved.snapshotSha256===input.snapshotSha256&&await current());
  return Object.freeze({...saved,ownerId:s.ownerId,projectId:s.projectId,operationId:meta.operationId,expectedGeneration:meta.expectedGeneration});
 }catch{return null;}
}

export function readActiveHostedPublicationBuild(client:PrismaClient,input:ActiveBuildInput){return readActiveBuild(client,input,false);}
/** Private verification authority has deliberately disabled hosting mutation flags.
 * This reader admits no publication, credentials, or provider operation; it
 * rechecks the durable command selected by the hosting-enabled worker. */
export function readActiveHostedPublicationVerification(client:PrismaClient,input:ActiveBuildInput){return readActiveBuild(client,input,true);}

/** Only one publication command per project. The serializable transaction
 * and unique command ID arbitrate concurrent HTTP requests. No provider work
 * is done here and no browser-supplied source is accepted. The worker may
 * schedule a new attempt only after a classified transient failure is reconciled. */
type PublicationRepairAccess=BuildAccessSnapshot & {supportActor?:QuickSupportActor};

/** Restore only a missing platform-owned file on an unactivated, database-free
 * draft. Use the normal owner/support audited CAS writer; the newly saved draft
 * still needs the entire production build and runtime verification. No changes
 * are made during worker admission, retry or provider reconciliation. */
async function repairFirstPublicationContracts(client:PrismaClient,s:Scope,saved:Awaited<ReturnType<typeof savedRequest>>,access:PublicationRepairAccess){
 need(access.userId===s.ownerId);
 if(saved.databaseRequired||saved.request.templateId!=="tanstack-start-v1"||!saved.needsRepair)return saved;
 const {acquireZoeGenerationOwnership}=await import("@zoeskoul/db/zoe-generation-ownership");
 const ownership=await acquireZoeGenerationOwnership(s.projectId);
 need(ownership);
 try{
  await ownership.check();
  const eligible=await client.$transaction(async tx=>{
   const p=await tx.buildProject.findFirst({where:ownedWhere(s,saved.sourceVersion),select:{hostedActivation:{select:{generation:true}}}});
   if(!p||p.hostedActivation||await hostedManagementBusy(tx,s)||await hasUnresolvedHostedPublicationAllocation(tx,s.projectId)||!await publicationMutationGateAvailable(tx,s.projectId))return false;
   const existing=await readHostedPublicationCommand(tx,s);
   if(existing&&["queued","running"].includes(existing.status))return false;
   return !await tx.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,completedAt:null,supersededBy:null},select:{id:true}});
  },{isolationLevel:"Serializable"});
  if(!eligible)return saved;
  const p=await projectReader(client,s.ownerId,s.projectId).getOwnedBuildProject(s.ownerId,s.projectId);
  need(p?.specification&&p.sourceVersion===saved.sourceVersion&&p.stackId==="tanstack-start-v1"&&p.status!=="archived"&&!hasUnpublishedZoeMediaReferences(p.workspace));
  const current=createRegisteredProductionBuildJob({workspace:p.workspace,buildProjectId:s.projectId,specification:p.specification,sourceVersion:p.sourceVersion},{detachedTransport:true});
  need(hash(JSON.stringify({files:current.files,binaryFiles:current.binaryFiles??[]}))===saved.snapshotSha256);
  if(hostedPublicationRequiresDatabase(p.specification.requirements.database,current.files))return saved;
  const {workspace}=prepareCompatibleProject(p.workspace,p.sourceVersion,p.stackId);
  if(workspace===p.workspace)return saved;
  const {saveBuildProjectSourceCommand}=await import("@zoeskoul/build-application");
  const {createPrismaBuildProjectSourceWriter}=await import("../../../zoebuild/src/lib/build/saveBuildProjectSource");
  // Validate registered build admission before saving the deterministic change.
  const expected=createRegisteredProductionBuildJob({workspace,buildProjectId:s.projectId,specification:p.specification,sourceVersion:p.sourceVersion+1},{detachedTransport:true});
  await ownership.check();
  need(selected(s)&&!await checkV1Feature(s.ownerId,"publish"));
  const result=await saveBuildProjectSourceCommand({access,buildProjectId:s.projectId,baseVersion:p.sourceVersion,workspace,writer:createPrismaBuildProjectSourceWriter(client,{...(access.supportActor?{supportActor:access.supportActor}:{})})});
  need(result?.sourceVersion===p.sourceVersion+1&&result.workspaceChanged);
  const repaired=await savedRequest(client,s);
  need(repaired.sourceVersion===result.sourceVersion&&repaired.snapshotSha256===hash(JSON.stringify({files:expected.files,binaryFiles:expected.binaryFiles??[]})));
  console.info("[ZOE-HOSTED-SOURCE-REPAIR]",{projectId:s.projectId,sourceVersion:repaired.sourceVersion,code:"CANONICAL_PLATFORM_FILES_RESTORED"});
  return repaired;
 }finally{await ownership.close();}
}

/** Build runs this only with the authenticated access snapshot. The private
 * peer receives a version, never the session, support actor or source data. */
export async function preparePublication(client:PrismaClient,s:Scope,access:PublicationRepairAccess){
 const old=await readHostedPublicationCommand(client,s);
 if(old&&["queued","running"].includes(old.status))return old.sourceVersion;
 return (await repairFirstPublicationContracts(client,s,await savedRequest(client,s),access)).sourceVersion;
}
export async function cancelQueuedPublication(client:PrismaClient,s:Scope,operationId:string){
 const row=await client.buildRun.findFirst({where:commandWhere(s)});
 if(!row||decode(s,row).operationId!==operationId)return false;
 if(row.status==="canceled")return true;
 if(row.status!=="queued")return false;
 const result=await client.buildRun.updateMany({where:{...commandWhere(s),status:"queued",completedAt:null,
  meta:{equals:decode(s,row)},buildProject:{status:{not:"archived"},codeProject:{archivedAt:null,ownerId:s.ownerId}}},
  data:{status:"canceled",completedAt:new Date(),summary:"Publication canceled before dispatch"}});
 return result.count===1;
}
export async function enqueueHostedPublication(client:PrismaClient,s:Scope,repairAccess?:PublicationRepairAccess,expectedVersion?:number,signal?:AbortSignal){
 const checkRevision=(version:number)=>{
  if(expectedVersion!==undefined&&expectedVersion!==version)throw Error("HOSTING_REVISION_CONFLICT");
 };
 need(selected(s)&&!await checkV1Feature(s.ownerId,"publish"));
 need(await client.buildProject.findFirst({where:{id:s.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:s.ownerId,archivedAt:null}},select:{id:true}}));
 const old=await readHostedPublicationCommand(client,s);if(old&&["queued","running"].includes(old.status)){checkRevision(old.sourceVersion);return old;}
 const saved=await savedRequest(client,s,false,signal);
 signal?.throwIfAborted();
 checkRevision(saved.sourceVersion);
 const {sourceVersion,snapshotSha256}=repairAccess?await repairFirstPublicationContracts(client,s,saved,repairAccess):saved;
 for(let attempt=0;attempt<3;attempt++){
  signal?.throwIfAborted();
  try{return await client.$transaction(async tx=>{
   const p=await tx.buildProject.findFirst({where:ownedWhere(s,sourceVersion),select:{hostedActivation:{select:{generation:true}}}});
   need(p);const generation=p.hostedActivation?.generation??0n;
   const meta:Meta={kind:PROVIDER,...s,sourceVersion,snapshotSha256,operationId:randomUUID(),expectedGeneration:generation.toString()};
   need(!await hostedManagementBusy(tx,s));
   const existing=await readHostedPublicationCommand(tx,s);if(existing&&["queued","running"].includes(existing.status)){checkRevision(existing.sourceVersion);return existing;}
   if(await hasUnresolvedHostedPublicationAllocation(tx,s.projectId)){
    const retained=await tx.buildRun.findFirst({where:commandWhere(s)});need(retained);return view(s,retained);
   }
   need(await publicationMutationGateAvailable(tx,s.projectId));
   const pending=await tx.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,completedAt:null,supersededBy:null},select:{id:true,requestedByOwnerId:true,action:true,expectedGeneration:true,targetSourceVersion:true}});
   if(pending){
    // An uncertain outcome remains pending. Only a provably unstarted first
    // publication with a newer saved revision may queue a replacement.
    const retained=existing&&await tx.buildRun.findFirst({where:commandWhere(s)});
    need(existing&&retained);
    const bound=decode(s,retained);
    need((pending.id===bound.operationId||pending.id===bound.supersedes)&&pending.requestedByOwnerId===s.ownerId&&pending.action==="publish"&&pending.expectedGeneration===BigInt(bound.expectedGeneration));
    if(pending.id===bound.operationId)need(pending.targetSourceVersion===bound.sourceVersion);
    if(generation!==0n||existing.status!=="failed"||pending.targetSourceVersion===null||sourceVersion<=pending.targetSourceVersion||sourceVersion<bound.sourceVersion)return view(s,retained);
    // Only the exact failed, unstarted predecessor can be replaced. An
    // unsuccessful replacement build leaves that original journal pending.
    const proof=await readSupersessionPredecessor(tx,s,pending.id,sourceVersion);
    if(!proof)return view(s,retained);
    if(pending.id===bound.operationId)need(proof.evidence.snapshotSha256===bound.snapshotSha256);
    else need(bound.supersedes===pending.id&&bound.expectedGeneration==="0");
    meta.supersedes=pending.id;
    need(retained.completedAt!==null);
    await tx.buildRun.create({data:{id:`hosted-command-history:${bound.operationId}`,buildProjectId:s.projectId,provider:"zoebuild-hosted-publication-command-history-v1",operation:"deploy",sourceVersion:bound.sourceVersion,status:"failed",startedAt:retained.startedAt,completedAt:retained.completedAt,errorCode:retained.errorCode,summary:retained.summary,meta:bound,createdAt:retained.createdAt,updatedAt:retained.updatedAt}});

   }
   if(existing){
    if(!pending){const retained=await tx.buildRun.findFirst({where:commandWhere(s)});need(retained);need(!decode(s,retained).supersedes||existing.status==="succeeded");}
    const reset=await tx.buildRun.updateMany({where:{...commandWhere(s),status:{in:["succeeded","failed","canceled"]},completedAt:{not:null}},data:{sourceVersion,meta,status:"queued",startedAt:null,completedAt:null,errorCode:null,summary:"Hosted publication queued"}});
    need(reset.count===1);const row=await tx.buildRun.findFirst({where:commandWhere(s)});need(row);return view(s,row);
   }
   const row=await tx.buildRun.create({data:{...commandWhere(s),sourceVersion,meta,status:"queued",summary:"Hosted publication queued"}});
   return view(s,row);
  },{isolationLevel:"Serializable"});}catch(e){if(!admissionConflict(e))throw e;}
 }
 throw Error("HOSTED_PUBLICATION_COMMAND_BUSY");
}
/** The worker entrypoint owns execution. Only the CAS winner may build or
 * dispatch. An interrupted running command is never automatically replayed. */
export async function advanceHostedPublication(client:PrismaClient,embeddedStore?:()=>BuildPublishBundleStore,delegate=false){
 need((currentTask()||process.env.ZOEHOSTING_PROCESS==="worker"||process.env.ZOEBUILD_GENERATION_WORKER_PROCESS==="1"));
 if(!productionHostedConfig(process.env)||process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1")return;
 const project={stackId:"tanstack-start-v1",status:{not:"archived" as const},codeProject:{archivedAt:null}};
 const include={buildProject:{select:{codeProject:{select:{ownerId:true}}}}} as const;
 const where={id:currentTask()?.commandId,provider:PROVIDER,operation:"deploy" as const,buildProject:project};
 // A stalled first publication must not block the next customer's queued work.
 const row=await client.buildRun.findFirst({where:{...where,status:"queued",completedAt:null},include,orderBy:[{createdAt:"asc"},{id:"asc"}]})
  ??await client.buildRun.findFirst({where:{...where,status:{in:["failed"]},summary:PUBLICATION_RETRY_PENDING_SUMMARY,updatedAt:{lt:new Date(Date.now()-2000)}},include,orderBy:[{updatedAt:"asc"},{id:"asc"}]})
  ??await client.buildRun.findFirst({where:{...where,status:{in:["failed"]},updatedAt:{lt:new Date(Date.now()-30_000)}},include,orderBy:[{updatedAt:"asc"},{id:"asc"}]})
  ??await client.buildRun.findFirst({where:{...where,status:{in:["running"]}},include,orderBy:[{updatedAt:"asc"},{id:"asc"}]});
 if(!row)return;
 checkSelection(row);
 if(delegate){await delegateSelection(client,row);return;}
 const s={projectId:row.buildProjectId,ownerId:row.buildProject.codeProject.ownerId};
 need(selected(s));
 const meta=decode(s,row);
 const {sourceVersion,operationId}=meta,expectedGeneration=BigInt(meta.expectedGeneration);
 const publicationStore=()=>{
   const mode=process.env.ZOEBUILD_PUBLICATION_STORAGE_MODE;
   if(process.env.ZOEHOSTING_PROCESS==="worker"){
    need(mode==="remote");
    return remotePublicationStore({ownerId:s.ownerId,buildProjectId:s.projectId,sourceVersion,operationId},"hosting");
   }
   if((mode===undefined||mode==="local")&&embeddedStore)return embeddedStore();
   if(mode!=="remote")throw Error("HOSTED_PUBLICATION_STORAGE_CONFIGURATION");
   return remotePublicationStore({ownerId:s.ownerId,buildProjectId:s.projectId,sourceVersion,operationId});
 };
 const running={...commandWhere(s),sourceVersion,status:"running" as const,completedAt:null,meta:{equals:meta}};
 // A worker crash after journal commit can be recovered without provider IO.
 if(row.status==="running"||row.status==="failed"){
  const committed=await client.buildHostedPublicationOperation.findFirst({where:{id:operationId,buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration,targetSourceVersion:sourceVersion,completedAt:{not:null},activationToken:{not:null}},select:{id:true}});
  const exact={...commandWhere(s),sourceVersion,status:row.status,meta:{equals:meta}};
  let recovered=!!committed;
  const retry=meta.automaticRetry;
  const retryPending=row.status==="failed"&&row.summary===PUBLICATION_RETRY_PENDING_SUMMARY&&retry?.notBeforeMs!==undefined&&retry.deadlineMs!==undefined;
  const {automaticRetry:_retry,...baseMeta}=meta;
  const stoppedMeta:Meta=retry?.count?{...baseMeta,automaticRetry:{count:retry.count}}:baseMeta;
  const stopRetry=async()=>{await client.buildRun.updateMany({where:{...exact,summary:PUBLICATION_RETRY_PENDING_SUMMARY},data:{summary:"Publication retry stopped; retained for reconciliation",meta:stoppedMeta}});};
  if(!recovered&&retryPending){
   // Rotate rather than block the queue while a previous attempt is fenced.
   const probe=await client.buildRun.updateMany({where:{...exact,summary:PUBLICATION_RETRY_PENDING_SUMMARY,updatedAt:{lt:new Date(Date.now()-2000)}},data:{updatedAt:new Date()}});
   if(probe.count!==1)return;
   if(Date.now()>=retry!.deadlineMs!){await stopRetry();return;}
   // A provider operation (including an unconfirmed one) is never replaced.
   if(await client.buildHostedPublicationOperation.findFirst({where:{id:operationId},select:{id:true}})){await stopRetry();return;}
  }
  if(!recovered&&(row.status==="failed"||readPublicationPhase(row.summary)==="PRODUCTION_BUILD")){
   // Preserve failed probe rotation even when allocation cleanup is blocked.
   if(row.status==="failed"&&!retryPending){
    const probe=await client.buildRun.updateMany({where:{...exact,updatedAt:{lt:new Date(Date.now()-30_000)}},data:{updatedAt:new Date()}});
    if(probe.count!==1)return;
   }
   // Seal the exact command before closing either verification role. Never
   // restart the build or migrate again during recovery.
   const terminal={...commandWhere(s),sourceVersion,status:"failed" as const,completedAt:{not:null},meta:{equals:meta}};
   const noHostedOperation=async()=>!await client.buildHostedPublicationOperation.findFirst({where:{id:operationId},select:{id:true}});
   const authorized=async()=>await noHostedOperation()&&!!await client.buildRun.findFirst({where:terminal,select:{id:true}});
   const seal=async()=>{
    if(!await noHostedOperation())return false;
    if(row.status==="running"){
     const changed=await client.buildRun.updateMany({where:{...running,summary:publicationPhaseSummary("PRODUCTION_BUILD"),errorCode:null},data:{status:"failed",completedAt:new Date(),errorCode:buildPrefix+"DATABASE_RECONCILIATION_REQUIRED",summary:"Interrupted database publication requires reconciliation; no preparation replay"}});
     if(changed.count!==1)return false;
    }
    return authorized();
   };
   const {reconcileExpiredHostedPublicationDatabase}=await import("../recovery/hostedPublicationDatabaseRecovery");
   if(await reconcileExpiredHostedPublicationDatabase(client,{...s,attemptId:operationId,sourceVersion,snapshotSha256:meta.snapshotSha256},meta.expectedGeneration,{seal,authorized,...(row.status==="failed"?{terminalAlreadyFailed:true as const}:{})}))return;
  }
  if(!recovered&&retryPending){
   if(Date.now()<retry!.notBeforeMs!)return;
   // Exact prior isolated allocation must be retired and the Runner must
   // independently prove it has no surviving execution. Never replay DDL.
   if(await hasUnresolvedHostedPublicationAllocation(client,s.projectId))return;
   const {confirmRunnerQuiescent}=await import("../../../zoebuild/src/lib/build/standaloneSyntheticBrowserDebug");
   if(!await confirmRunnerQuiescent({...s,sourceVersion,attemptId:operationId,snapshotSha256:meta.snapshotSha256}))return;
   let saved:Awaited<ReturnType<typeof savedRequest>>;
   try{saved=await savedRequest(client,s);}catch{await stopRetry();return;}
   if(saved.sourceVersion!==sourceVersion||saved.snapshotSha256!==meta.snapshotSha256){await stopRetry();return;}
   await client.$transaction(async tx=>{
    const p=await tx.buildProject.findFirst({where:ownedWhere(s,sourceVersion),select:{id:true,hostedActivation:{select:{generation:true}}}});
    if(!p||(p.hostedActivation?.generation??0n)!==expectedGeneration){await tx.buildRun.updateMany({where:{...exact,summary:PUBLICATION_RETRY_PENDING_SUMMARY},data:{summary:"Publication retry stopped; saved revision changed",meta:stoppedMeta}});return;}
    if(await hostedManagementBusy(tx,s)||!await publicationMutationGateAvailable(tx,s.projectId)||await hasUnresolvedHostedPublicationAllocation(tx,s.projectId))return;
    if(await tx.buildHostedPublicationOperation.findFirst({where:{id:operationId},select:{id:true}}))return;
    const pending=await tx.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,completedAt:null,supersededBy:null},select:{id:true}});
    // A capacity-rejected replacement never reached hosted runtime. Preserve
    // its original predecessor and re-prove eligibility inside the retry CAS.
    // A different or already superseded admission is not permission to retry.
    if(meta.supersedes){
     if(pending?.id!==meta.supersedes||!await readSupersessionPredecessor(tx,s,meta.supersedes,sourceVersion)){
      await tx.buildRun.updateMany({where:{...exact,summary:PUBLICATION_RETRY_PENDING_SUMMARY},data:{summary:"Publication retry stopped; predecessor changed",meta:stoppedMeta}});return;
     }
    }else if(pending)return;
    if(Date.now()>=retry!.deadlineMs!)return;
    const old=await tx.buildRun.findFirst({where:{...exact,summary:PUBLICATION_RETRY_PENDING_SUMMARY,completedAt:{not:null}}});if(!old)return;
    // Archive the terminal operation and replace only via exact CAS inside
    // the same serializable transaction. The new UUID consumes a new isolated
    // copy and never reuses the prior database or provider operation.
    const next:Meta={...meta,operationId:randomUUID(),automaticRetry:{count:retry!.count+1}};
    const changed=await tx.buildRun.updateMany({where:{...exact,summary:PUBLICATION_RETRY_PENDING_SUMMARY,completedAt:{not:null}},data:{meta:next,status:"queued",startedAt:null,completedAt:null,errorCode:null,summary:"Hosted publication queued"}});
    if(changed.count!==1)return;
    await tx.buildRun.create({data:{id:`hosted-command-history:${operationId}`,buildProjectId:s.projectId,provider:"zoebuild-hosted-publication-command-history-v1",operation:"deploy",sourceVersion,status:"failed",startedAt:old.startedAt,completedAt:old.completedAt,errorCode:old.errorCode,summary:old.summary,meta,createdAt:old.createdAt,updatedAt:old.updatedAt}});
   },{isolationLevel:"Serializable"});
   return;
  }
  if(!recovered&&row.status==="running"&&readPublicationPhase(row.summary)==="HOSTED_RUNTIME"){
   // A killed worker may have lost the response after provider activation but
   // before committing the selection. Reconcile only a durable acknowledgement;
   // this can race a live worker and therefore must never dispatch or rebuild.
   const probe=await client.buildRun.updateMany({where:{...exact,completedAt:null,summary:publicationPhaseSummary("HOSTED_RUNTIME"),updatedAt:{lt:new Date(Date.now()-30_000)}},data:{updatedAt:new Date()}});
   if(probe.count!==1)return;
   try{recovered=await recoverFailedFencedRelease(client,s,{operationId,sourceVersion,expectedGeneration,snapshotSha256:meta.snapshotSha256},publicationStore,undefined,"acknowledgement-only");}catch{/* Keep the exact pending intent until provider evidence is available. */}
  }
  if(!recovered&&row.status==="failed"){
   // Existing runtime claims are never redispatched. Probe rotated above.
   try{recovered=await recoverFailedFencedRelease(client,s,{operationId,sourceVersion,expectedGeneration,snapshotSha256:meta.snapshotSha256},publicationStore,async (expected:TanstackPublishArtifactReference,retainedBundle)=>{
    const authorize=async()=>{
      need(await client.buildRun.findFirst({where:exact,select:{id:true}}));
      const saved=await savedRequest(client,s);need(saved.sourceVersion===sourceVersion&&saved.snapshotSha256===meta.snapshotSha256);
      return saved;
    };
    const saved=await authorize(),actorKey=await requireRunnerActorKey(s.ownerId);
    // A failed database publication is never rebuilt in the ordinary lane.
    // Its exact retained bundle already carries the isolated verification
    // proof; renew only the short-lived dependency export stream for it.
    if(saved.databaseRequired){
      need(retainedBundle&&expected.ownerId===s.ownerId&&expected.buildProjectId===s.projectId&&expected.sourceVersion===sourceVersion&&expected.snapshotSha256===meta.snapshotSha256);
      return retainedHostedDependencySource({ownerId:s.ownerId,projectId:s.projectId,sourceVersion,expected,request:saved.request,bundle:retainedBundle,actorKey,authorize:async()=>{await authorize();}});
    }
    // Reuse Runner's original request identity; an expired result may be
    // rebuilt, but only a byte-identical, fully verified bundle can continue.
    const execution=verifiedExecution(await executeTrustedProductionBuildAtRunner({actorKey,request:saved.request,requestId:operationId}));
    const {receipt,ticket}=dependencyTicket(execution);
    const store=publicationStore();
    const ref=await stageTanstackPublishArtifact({ownerId:s.ownerId,request:saved.request,execution,store:{read:key=>store.read(key),putIfAbsent:async candidate=>{
      need(candidate.key===expected.objectKey&&candidate.sha256===expected.objectSha256&&hash(candidate.bytes)===expected.objectSha256);
      const retained=await store.read(candidate.key);need(retained&&hash(retained)===expected.objectSha256);return "already-exists" as const;
    }}});
    need(ref.objectKey===expected.objectKey&&ref.objectSha256===expected.objectSha256&&ref.artifactSha256===expected.artifactSha256&&ref.snapshotSha256===expected.snapshotSha256);
    return async signal=>{await authorize();return openRunnerRuntimeDependencyStream(actorKey,{scope:{buildProjectId:s.projectId,sourceVersion,receipt},ticket},signal);};
   });}catch{/* Unknown or missing proof remains pending. Never repeat preparation. */}
  }
  if(recovered)await client.buildRun.updateMany({where:exact,data:{status:"succeeded",completedAt:new Date(),errorCode:null,summary:"Hosted deployment committed"}});
  return;
 }
 if(row.status!=="queued")return;
 const claim=await client.buildRun.updateMany({where:{...commandWhere(s),sourceVersion,status:"queued",completedAt:null,meta:{equals:meta}},data:{status:"running",startedAt:new Date(),summary:publicationPhaseSummary("AUTHORIZATION")}});
 if(claim.count!==1)return;
 const authorize=async()=>{
  need(selected(s)&&!await checkV1Feature(s.ownerId,"publish"));
  const current=await client.buildProject.findFirst({where:ownedWhere(s,sourceVersion),select:{id:true,hostedActivation:{select:{generation:true}}}});
  need(current&&(current.hostedActivation?.generation??0n)===expectedGeneration&&await client.buildRun.findFirst({where:running,select:{id:true}}));
 };
 const progress:{phase:PublicationPhase}={phase:"AUTHORIZATION"};
 const enterPhase=async(next:PublicationPhase)=>{
  progress.phase=next;
  const changed=await client.buildRun.updateMany({where:running,data:{summary:publicationPhaseSummary(next)}});
  need(changed.count===1);
 };
 try{
  await authorize();
  await enterPhase("SAVED_SOURCE");
  const saved=await savedRequest(client,s);
  need(saved.sourceVersion===sourceVersion&&saved.snapshotSha256===meta.snapshotSha256);
  await enterPhase("HOSTNAME");
  const hostname=await reserveHostedHostname(client,{ownerId:s.ownerId,buildProjectId:s.projectId});
  await authorize();
  const store=publicationStore();
  const actorKey=await requireRunnerActorKey(s.ownerId);
  // The shared Runner transport still declares the static artifact response.
  // Inspect the actual wire discriminant, then use the canonical staging
  // validator for the full receipt before consuming the dependency handoff.
  await enterPhase("PRODUCTION_BUILD");
  const admitted=await readActiveHostedPublicationBuild(client,{...s,operationId,sourceVersion,snapshotSha256:meta.snapshotSha256});
  need(admitted&&admitted.databaseRequired===saved.databaseRequired);
  const execution=verifiedExecution(admitted.databaseRequired
   ?await (await import("../runtime/hostedPublicationDatabaseBuild")).executeHostedPublicationDatabaseBuild(client,admitted)
   :await executeTrustedProductionBuildAtRunner({actorKey,request:admitted.request,requestId:operationId}));
  const {receipt,ticket}=dependencyTicket(execution);
  await authorize();
  await enterPhase("ARTIFACT_STORAGE");
  const {reservePublicationStorage}=await import("@zoeskoul/platform-server/billing/platformResourceLedger");
  const ref=await stageTanstackPublishArtifact({ownerId:s.ownerId,request:saved.request,execution,store,
    reserveStorage:(key,bytes)=>reservePublicationStorage(client,s.ownerId,key,bytes)});
  need(ref.snapshotSha256===meta.snapshotSha256);
  const bytes=await readVerifiedHostedBundle(store,ref.objectKey,ref.objectSha256);need(bytes);
  await authorize();
  await enterPhase("HOSTED_RUNTIME");
  const record=await publishFencedRelease(client,{...s,hostname},expectedGeneration,ref,bytes,async signal=>{
   await authorize();return openRunnerRuntimeDependencyStream(actorKey,{scope:{buildProjectId:s.projectId,sourceVersion,receipt},ticket},signal);
  },operationId,...(meta.supersedes?[meta.supersedes] as const:[]));
  need(record.state==="completed"&&record.operation.operationId===operationId&&record.generation===expectedGeneration+1n);
  const done=await client.buildRun.updateMany({where:running,data:{status:"succeeded",completedAt:new Date(),summary:"Hosted deployment committed"}});need(done.count===1);
 }catch(error){
  // The exact journal survives any ambiguous outcome. No synthetic success,
  // credential redispatch or repeat DDL. An operator may recover an existing ack.
  const failureCode=progress.phase==="HOSTED_RUNTIME"?hostedPublicationFailureCode(error):undefined;
  const errorCode=progress.phase==="PRODUCTION_BUILD"?buildFailureCode(error):failureCode&&failureCode!=="HOSTED_RUNTIME_CAUSE_UNCONFIRMED"?`HOSTED_PUBLICATION_${progress.phase}_${failureCode}`:`HOSTED_PUBLICATION_${progress.phase}_UNCONFIRMED`;
  if(progress.phase==="HOSTED_RUNTIME"){
   // Never log arbitrary exception text or provider response bodies. These
   // closed codes locate the failed preparation/activation guard only.
   console.warn("[ZOE-HOSTED-PUBLICATION-FAILURE]",{projectId:s.projectId,attemptId:operationId,stage:progress.phase,code:failureCode});
  }
  // Only the known Runner capacity refusal can retry a superseding build.
  // Other failures of a replacement remain terminal until reviewed.
  const retry=progress.phase==="PRODUCTION_BUILD"&&(!meta.supersedes||errorCode===buildPrefix+"RUNNER_RATE_LIMITED")&&retryablePublicationBuild(errorCode)?schedulePublicationRetry(meta.automaticRetry,Date.now()):null;
  await client.buildRun.updateMany({where:running,data:{status:"failed",completedAt:new Date(),errorCode,summary:retry?PUBLICATION_RETRY_PENDING_SUMMARY:"Publication requires reconciliation; no preparation replay",...(retry?{meta:{...meta,automaticRetry:retry}}:{})}});
 }
}
export function startHostedPublicationSupervisor(client:PrismaClient,embeddedStore?:()=>BuildPublishBundleStore){
 let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,inFlight:Promise<void>|undefined;
 const tick=()=>{if(stopped)return;inFlight=(async()=>{
  if(!embeddedStore&&!await hostingDatabasePrivileges(client,"worker"))throw Error("HOSTING_DATABASE_PRIVILEGES");
  if(stopped)return;
  if(embeddedStore){
   await withHostingAdmission(client,"embedded-worker",async()=>{if(!await advanceHostedManagement(client))await advanceHostedPublication(client,embeddedStore);});
  }else if(!await withHostingAdmission(client,"private-worker",()=>advanceHostedManagement(client,true))&&!stopped){
   await withHostingAdmission(client,"private-worker",()=>advanceHostedPublication(client,undefined,true));
  }
 })().catch(()=>{console.warn("HOSTED_PUBLICATION_COMMAND_UNAVAILABLE");}).finally(()=>{inFlight=undefined;if(!stopped)timer=setTimeout(tick,2000);});};
 tick();return {async stop(){stopped=true;if(timer)clearTimeout(timer);await inFlight;}};
}
