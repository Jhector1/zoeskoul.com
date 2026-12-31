import {isDeepStrictEqual} from "node:util";
import {STANDALONE_RENDER_SMOKE_MODE,STANDALONE_RENDER_SMOKE_SHA256,standaloneRenderSmokeEvidence} from "@zoeskoul/build-executor-contracts";
import "server-only";
import {runInitialDevelopmentApply,runVerifiedDevelopmentPromotionRecovery} from "./standaloneInitialDevelopmentApplyOrder";
import {canonicalDevelopmentHistory,observeDevelopmentMigrationPlan} from "./standaloneDevelopmentMigrationPlan";
import {expectedStandaloneDevelopmentHistory} from "./standaloneDevelopmentSchemaAdmission";
import {requiresCandidateCommerceVerification,hasCandidateCommerceTransport,parseBrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import {configuredStandaloneDatabaseAdmin,createStandaloneDatabaseJournal,ensureVerificationDatabase,verifyStandaloneDatabaseAdmission,type VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {prepareOwnedStandaloneDraftDependencies} from "./zoeStandaloneDraftDependencies";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import {executeScopedVerificationMigrationAtRunner,executeScopedVerificationRuntimeAtRunner,executeScopedVerificationCompilerAtRunner,executeScopedBrowserDebugAtRunner} from "./buildExecutorValidation";
import {beginSyntheticBrowserDebug,observeClosedSyntheticBrowserDebug,createSyntheticDebugCommandJournal,readSyntheticDebugAdmission,syntheticBrowserDebugAttemptId} from "./standaloneSyntheticBrowserDebug";
import {createZoeBrowserDebugAgent,type ZoeBrowserDebugActivity} from "./zoeBrowserDebugAgent";
import type {AiJsonRequest} from "@zoeskoul/ai-json";
import type {BrowserDebugObservation} from "@zoeskoul/build-executor-contracts";
import {standaloneCompilerIdentityValid,approvedStandaloneDevelopmentApplyAttempt,readStandaloneDraftProject,resolveStandaloneRecoveryGeneration} from "./zoeStandaloneDraftAuthority";
import {standaloneVerificationDatabaseAllowed} from "./standaloneVerificationDatabaseAuthority";
import {runtimeVerificationPlan,parseRuntimeEvidence,parseRuntimeBrowserRejection,runtimeEvidenceMatchesPlan} from "./standaloneVerificationRuntimeJournal";
import {parseExpectedMigrationHistory} from "./standaloneVerificationMigrationJournal";

const PROVIDER="zoebuild-independent-postgres-v1";
const MIGRATION_PROVIDER="zoebuild-verification-migration-v1";
const ATTEMPT=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sha=(value:string)=>createHash("sha256").update(value,"utf8").digest("hex");
function need(ok:unknown,code="APP_DATABASE_VERIFICATION_DISPATCH_DENIED"):asserts ok {if(!ok)throw Error(code);}

/** Private server-only bridge, not an HTTP action or save grant. Preparation
 * reads the owned, approved checkpoint through GEN9F-B. The request stays in
 * this closure: the operator cannot replace files between planning and DDL.
 * Provisioning, runtime credentials and promotion require current owned
 * resource, operation and journal authority on both services.
 * A failed/ambiguous attempt is never replayed. */
export async function prepareOwnedStandaloneDraftMigration(input:Parameters<typeof prepareOwnedStandaloneDraftDependencies>[0]&Readonly<{assertDatabaseAuthorization:()=>Promise<void>}>) {
 input=Object.freeze({...input,access:Object.freeze({...input.access,entitlements:Object.freeze([...input.access.entitlements])})});
 const client=input.client;
 await input.assertDatabaseAuthorization();
 const prepared=await prepareOwnedStandaloneDraftDependencies(input);
 input.onPreparationStage?.("migration-plan");
 need(prepared.state==="dependencies-prepared-unverified"&&prepared.workspaceSha256===candidateCommitRequestDigest(prepared.workspace));
 const assertAuthorizedCandidate=async()=>{await input.assertDatabaseAuthorization();await prepared.assertCurrent();};
 const request=prepared.request;
 const commerceRequired=prepared.verificationPlan?.commerceRequired;
 need(!!commerceRequired===(requiresCandidateCommerceVerification(request.files,prepared.specification.requirements.commerce))&&!!commerceRequired===hasCandidateCommerceTransport(request.files),"APP_DATABASE_COMMERCE_PLAN_DENIED");
 need(request.buildProjectId===prepared.projectId&&request.sourceVersion===prepared.baseVersion&&request.stackId==="tanstack-start-v1"&&request.templateId==="tanstack-start-v1"&&request.browserChecks===undefined);
 const files=new Map(request.files.map(f=>[f.path,f.content]));
 need(files.size===request.files.length&&files.has("prisma.config.ts")&&[...files.keys()].some(p=>/^prisma\/.+\.prisma$/.test(p)),"APP_DATABASE_MIGRATION_SOURCE_DENIED");
 const manifest=JSON.parse(files.get("package.json")??"{}") as {dependencies?:Record<string,unknown>;devDependencies?:Record<string,unknown>};
 need((manifest.dependencies?.prisma??manifest.devDependencies?.prisma)==="7.8.0","APP_DATABASE_NATIVE_TOOL_VERSION_UNSUPPORTED");
 // Correlation with the independently validated Runner migration history, not
 // an attempt to infer whether the candidate SQL implements the user's intent.
 const {baseline,target:history}=canonicalDevelopmentHistory(prepared.savedMigrationHistory,expectedStandaloneDevelopmentHistory(request.files));
 const copyPlan=baseline.length?{baseline,target:history}:null;
 let existingDevelopmentEligible=false;
 if(copyPlan){try{const {compilePendingAdditiveMigrations}=await import("./standaloneAdditiveMigrationPolicy");compilePendingAdditiveMigrations(request.files,baseline,history);existingDevelopmentEligible=true;}catch{/* Unsupported migrations remain private. */}}
 const snapshotSha256=sha(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]}));
 need(snapshotSha256===prepared.snapshotSha256);
 input.onPreparationStage?.("candidate-recheck");
 await assertAuthorizedCandidate();
 let started=false;
 let compilerStarted=false;
 function scopedAttempt(attemptId:string){
  need(ATTEMPT.test(attemptId));
  const scope:VerificationDatabaseScope=Object.freeze({ownerId:prepared.ownerId,projectId:prepared.projectId,sourceVersion:prepared.baseVersion,attemptId,snapshotSha256});
  const authorize=async(candidate:VerificationDatabaseScope)=>{
   try {
    if(candidate.ownerId!==scope.ownerId||candidate.projectId!==scope.projectId||candidate.sourceVersion!==scope.sourceVersion||candidate.attemptId!==scope.attemptId||candidate.snapshotSha256!==scope.snapshotSha256||!standaloneVerificationDatabaseAllowed(scope))return false;
    await assertAuthorizedCandidate();
    // Match the exact operator-owned project BEFORE allocating. The
    // authority independently enforces the same identity at handoff.
    const project=await client.buildProject.findFirst({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:"draft",codeProject:{ownerId:scope.ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:scope.sourceVersion}},select:{id:true}});
    await assertAuthorizedCandidate();
    return project?.id===scope.projectId&&standaloneVerificationDatabaseAllowed(scope);
   }catch{return false;}
  };
  return {scope,authorize};
 }
 async function executeScopedCompilerPreflight(attemptId:string){
  const scope={ownerId:prepared.ownerId,projectId:prepared.projectId,sourceVersion:prepared.baseVersion,snapshotSha256};
  const assertAuthorized=async()=>{
   await assertAuthorizedCandidate();
   need(standaloneCompilerIdentityValid({...scope,attemptId})&&await readStandaloneDraftProject(client,scope),"APP_DATABASE_COMPILER_ADMISSION_DENIED");
   await assertAuthorizedCandidate();
  };
  await assertAuthorized();
  need(!compilerStarted,"APP_DATABASE_COMPILER_ADMISSION_DENIED");compilerStarted=true;
  try{return await executeScopedVerificationCompilerAtRunner({ownerId:scope.ownerId,attemptId,request,assertAuthorized});}
  finally{await assertAuthorized();}
 }
 const resourceWhere=(attemptId:string)=>({buildProjectId:prepared.projectId,type:"database" as const,provider:PROVIDER,config:{path:["environment"],equals:"verification"},AND:[{config:{path:["attemptId"],equals:attemptId}}]});
 const readResources=(attemptId:string)=>client.buildResource.findMany({where:resourceWhere(attemptId),select:{id:true,status:true,config:true,providerRef:true}});
 type ScopedResource=Awaited<ReturnType<typeof readResources>>[number];
 function boundResource(scope:VerificationDatabaseScope,resource:ScopedResource|undefined){
  const c=resource?.config;
  if(!resource||resource.status!=="ready"||typeof resource.providerRef!=="string"||!/^[a-f0-9]{32}$/.test(resource.providerRef)||!c||typeof c!=="object"||Array.isArray(c)||c.schemaVersion!==1||c.environment!=="verification"||c.ownerId!==scope.ownerId||c.allocationId!==resource.providerRef||c.attemptId!==scope.attemptId||c.snapshotSha256!==scope.snapshotSha256||c.sourceVersion!==scope.sourceVersion||"syntheticBrowserDebug" in c||typeof c.expiresAtMs!=="number"||!Number.isSafeInteger(c.expiresAtMs)||c.expiresAtMs<=Date.now())return null;
  return {resource,config:c,allocationId:resource.providerRef,expiresAtMs:c.expiresAtMs};
 }
 const resultFor=(scope:VerificationDatabaseScope,resourceId:string)=>Object.freeze({state:"migration-history-verified-unpromoted" as const,ownerId:scope.ownerId,projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,snapshotSha256,resourceId,checkpointSha256:prepared.checkpointSha256,workspaceSha256:prepared.workspaceSha256});
 async function readSucceeded(scope:VerificationDatabaseScope,resourceId:string){
  const row=await client.buildRun.findFirst({where:{id:scope.attemptId,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"migrate",provider:MIGRATION_PROVIDER,status:"succeeded"},select:{meta:true}});
  const meta=row?.meta;
  return !!(meta&&typeof meta==="object"&&!Array.isArray(meta)&&meta.kind===MIGRATION_PROVIDER&&meta.ownerId===scope.ownerId&&meta.resourceId===resourceId&&meta.snapshotSha256===snapshotSha256&&typeof meta.bindingFingerprint==="string"&&/^[a-f0-9]{64}$/.test(meta.bindingFingerprint)&&JSON.stringify(parseExpectedMigrationHistory(meta.history))===JSON.stringify(history));
 }
 /** Recognize only a completed, authenticated copy whose first migration has
  * never been admitted. Allocation alone, partial copy and unknown DDL are not
  * recoverable here. This is observation, not a dispatch/credential grant. */
 async function readCopyAwaitingMigration(attemptId:string){
  if(!copyPlan)return null;
  const {scope,authorize}=scopedAttempt(attemptId);
  const read=()=>readResources(attemptId);
  const noClaims=async()=>!await client.buildRun.findFirst({where:{id:attemptId},select:{id:true}})&&!await client.buildRun.findFirst({where:{id:`runtime:${attemptId}`},select:{id:true}});
  if(!await authorize(scope)||!await noClaims())return null;
  const resources=await read(),bound=boundResource(scope,resources[0]);
  if(resources.length!==1||!bound)return null;
  const {resource,config:c,allocationId,expiresAtMs}=bound;
  const {parseExistingDataCopyPlan,readExistingDataCopy}=await import("./standaloneExistingDataVerification");
  if(!isDeepStrictEqual(parseExistingDataCopyPlan(c.existingDataVerification),copyPlan))return null;
  const admin=configuredStandaloneDatabaseAdmin(process.env);
  if(c.clusterSystemId!==admin.fence.applicationSystemId)return null;
  // Observation only. The execution path independently runs cluster admission
  // before rechecking the copied database and issuing its first migration.
  const {readActiveStandaloneRuntimePlan}=await import("./standaloneActiveRuntimePlan");
  const active=await readActiveStandaloneRuntimePlan(client,scope);
  if(!active||active.executionId!==input.executionId||active.checkpointSha256!==prepared.checkpointSha256||active.operationId!==prepared.operationId)return null;
  const copy=await readExistingDataCopy(client,scope,resource.id,allocationId,copyPlan,process.env);
  if(!copy||copy.evidence.clusterSystemId!==admin.fence.applicationSystemId||!await noClaims()||!isDeepStrictEqual(resources,await read())||!isDeepStrictEqual(active,await readActiveStandaloneRuntimePlan(client,scope))||expiresAtMs<=Date.now()||!await authorize(scope))return null;
  return {resourceId:resource.id,allocationId,resource,active,evidenceSeal:copy.evidence.seal,recoverySeal:copy.recoveryArchive.seal};
 }
 async function canResumeCopiedMigration(attemptId:string){
  try{return !!await readCopyAwaitingMigration(attemptId);}catch{return false;}
 }
 /** A lost reply is not permission to repeat DDL. Recover the exact succeeded
  * journal only, never claim current database behavior or grant runtime access. */
 async function observeScopedMigration(attemptId:string){
  const {scope,authorize}=scopedAttempt(attemptId);
  need(await authorize(scope));
  const [resources,existing]=await Promise.all([readResources(attemptId),client.buildRun.findFirst({where:{id:attemptId},select:{id:true}})]);
  need(resources.length<=1,"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  const resource=resources[0];
  await assertAuthorizedCandidate();
  if(!resource&&!existing){need(await authorize(scope));return null;}
  if(resource&&!existing&&await readCopyAwaitingMigration(attemptId))return null;
  const bound=boundResource(scope,resource);
  need(bound&&existing,"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  const {resource:retained,config:c,allocationId,expiresAtMs}=bound;
  const admin=configuredStandaloneDatabaseAdmin(process.env);
  need(c.clusterSystemId===admin.fence.applicationSystemId,"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  await verifyStandaloneDatabaseAdmission(client,admin);
  if(copyPlan){
   const {parseExistingDataCopyPlan,readExistingDataCopy}=await import("./standaloneExistingDataVerification");
   const {isDeepStrictEqual}=await import("node:util");
   need(isDeepStrictEqual(parseExistingDataCopyPlan(c.existingDataVerification),copyPlan)&&await readExistingDataCopy(client,scope,retained.id,allocationId,copyPlan,process.env),"APP_DATABASE_EXISTING_DATA_COPY_REQUIRED");
  }
  need(await readSucceeded(scope,retained.id)&&await authorize(scope),"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  const current=await readResources(attemptId);
  need(current.length===1&&candidateCommitRequestDigest(current[0])===candidateCommitRequestDigest(retained)&&expiresAtMs>Date.now()&&await authorize(scope),"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  return resultFor(scope,retained.id);
 }
 async function executeScopedMigration(attemptId:string) {
  need(!started);
  const {scope,authorize}=scopedAttempt(attemptId);
  need(await authorize(scope));
  // Recheck the one-shot guard after the async authorization to prevent two
  // concurrent calls on the same private handle. The durable allocator also
  // rejects reuse across different handles/processes.
  need(!started);started=true;
  const [prior,run]=await Promise.all([
    client.buildResource.findFirst({where:resourceWhere(attemptId),select:{id:true}}),
    client.buildRun.findFirst({where:{id:attemptId},select:{id:true}}),
  ]);
  need(!run,"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  const retained=prior?await readCopyAwaitingMigration(attemptId):null;
  need(!prior||retained,"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  const admin=await (async()=>{
   try{const a=configuredStandaloneDatabaseAdmin(process.env);await verifyStandaloneDatabaseAdmission(client,a);return a;}
   catch{throw Error("APP_DATABASE_VERIFICATION_DISPATCH_DENIED");}
  })();
  need(await authorize(scope));
  if(copyPlan&&!retained){
   const {existingDataVerificationConfigured}=await import("./standaloneExistingDataVerification");
   const {configuredRecoveryArchive,preflightRecoveryArchive}=await import("./standaloneExistingDataRecoveryArchive");
   const {readActiveStandaloneRuntimePlan}=await import("./standaloneActiveRuntimePlan");
   const active=await readActiveStandaloneRuntimePlan(client,scope);
   need(existingDataVerificationConfigured(process.env)&&active&&active.executionId===input.executionId&&active.checkpointSha256===prepared.checkpointSha256&&active.operationId===prepared.operationId,"APP_DATABASE_EXISTING_DATA_COPY_REQUIRED");
   await preflightRecoveryArchive(configuredRecoveryArchive(process.env,"0".repeat(64)));
   need(await authorize(scope),"APP_DATABASE_EXISTING_DATA_COPY_REQUIRED");
  }
  try {
   let resourceId:string;
   if(retained){
    need(copyPlan);
    const {confirmRunnerQuiescent}=await import("./standaloneSyntheticBrowserDebug");
    need(await confirmRunnerQuiescent(scope),"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
    const stillReady=async()=>await authorize(scope)&&isDeepStrictEqual(retained,await readCopyAwaitingMigration(attemptId));
    const {assertCopiedBaselinePreserved}=await import("./standaloneExistingDataVerification");
    // The source copy is never repeated. Recheck the exact archive, the
    // isolated baseline, and absence of a migration/runtime claim before the
    // existing authority performs its unique first migration admission.
    await assertCopiedBaselinePreserved({client,scope,resourceId:retained.resourceId,allocationId:retained.allocationId,admin,plan:copyPlan,env:process.env,authorize:stillReady});
    need(await stillReady(),"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
    resourceId=retained.resourceId;
   }else{
    const journal=copyPlan?createStandaloneDatabaseJournal(client,undefined,{scope,...copyPlan}):createStandaloneDatabaseJournal(client);
    const allocation=await ensureVerificationDatabase({scope,authorize,journal,connect:admin.connect,fence:admin.fence});
    need(allocation.state==="ready"&&allocation.resourceId&&await authorize(scope));
    resourceId=allocation.resourceId;
    if(copyPlan){
     const {prepareExistingDataVerificationCopy}=await import("./standaloneExistingDataVerification");
     const {readActiveStandaloneRuntimePlan}=await import("./standaloneActiveRuntimePlan");
     const active=await readActiveStandaloneRuntimePlan(client,scope);
     need(active&&active.executionId===input.executionId&&active.checkpointSha256===prepared.checkpointSha256&&active.operationId===prepared.operationId,"APP_DATABASE_EXISTING_DATA_COPY_REQUIRED");
     const {isDeepStrictEqual}=await import("node:util");
     // Snapshot copy is read-only on the original. Close preview sessions while taking
     // the consistent copy; release this temporary barrier before candidate execution.
     // Persistent DDL uses the separate non-expiring migration drain below.
     const {requireRunnerActorKey}=await import("../server/runnerActorKey");
     const {drainTrustedReactProjectPreviewsAtRunner,releaseTrustedReactProjectPreviewDrainAtRunner}=await import("./reactPreviewRunnerClient");
     const actorKey=await requireRunnerActorKey(scope.ownerId);
     const drain=await drainTrustedReactProjectPreviewsAtRunner({actorKey,buildProjectId:scope.projectId});
     need(drain.ok===true&&typeof drain.drainId==="string"&&drain.drainId.length>0,"APP_DATABASE_EXISTING_DATA_COPY_REQUIRED");
     try{await prepareExistingDataVerificationCopy({client,scope,resourceId:allocation.resourceId,admin,plan:copyPlan,authorize:async()=>await authorize(scope)&&isDeepStrictEqual(active,await readActiveStandaloneRuntimePlan(client,scope)),env:process.env});}
     finally{const released=await releaseTrustedReactProjectPreviewDrainAtRunner({actorKey,buildProjectId:scope.projectId,drainId:drain.drainId});need(released.ok===true,"APP_DATABASE_EXISTING_DATA_COPY_REQUIRED");}
    }
   }
   need(await authorize(scope));
   const receipt=await executeScopedVerificationMigrationAtRunner({ownerId:scope.ownerId,attemptId,request});
   need(receipt.state==="migration-history-verified"&&receipt.projectId===scope.projectId&&receipt.sourceVersion===scope.sourceVersion&&receipt.attemptId===attemptId&&receipt.snapshotSha256===snapshotSha256);
   need(await readSucceeded(scope,resourceId));
   need(await authorize(scope));
   return resultFor(scope,resourceId);
  }catch{throw Error("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");}
 }
 async function observeScopedRuntime(attemptId:string,browserChecks:unknown){
  const migration=await observeScopedMigration(attemptId);
  need(migration,"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  const {scope,authorize}=scopedAttempt(attemptId);
  need(prepared.verificationPlan,"APP_DATABASE_RUNTIME_PLAN_DENIED");
  const plan=runtimeVerificationPlan(prepared.verificationPlan.plan,commerceRequired),checks=parseBrowserFunctionalChecks(browserChecks);
  const browserSha256=sha(JSON.stringify(checks));
  need(plan.browserSha256===browserSha256&&await authorize(scope));
  const journal=await client.buildRun.findFirst({where:{id:`runtime:${attemptId}`},select:{meta:true,status:true,buildProjectId:true,sourceVersion:true,operation:true,provider:true}});
  await assertAuthorizedCandidate();
  if(!journal)return null;
  need(journal.status==="succeeded"&&journal.buildProjectId===scope.projectId&&journal.sourceVersion===scope.sourceVersion&&journal.operation==="test"&&journal.provider==="zoebuild-verification-runtime-v1","APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  const meta=journal.meta;
  need(meta&&typeof meta==="object"&&!Array.isArray(meta)&&meta.kind==="zoebuild-verification-runtime-v1"&&meta.ownerId===scope.ownerId&&meta.resourceId===migration.resourceId&&meta.snapshotSha256===snapshotSha256&&meta.checkpointSha256===prepared.checkpointSha256&&meta.operationId===prepared.operationId&&typeof meta.bindingFingerprint==="string"&&/^[a-f0-9]{64}$/.test(meta.bindingFingerprint)&&meta.browserSha256===browserSha256&&meta.apiSha256===plan.apiSha256&&meta.commerceRequired===plan.commerceRequired&&meta.readbackSha256===plan.readbackSha256&&meta.readbackCount===plan.checks.length&&meta.verificationMode===plan.verificationMode,"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  const evidence=parseRuntimeEvidence(meta.evidence);
  need(evidence&&runtimeEvidenceMatchesPlan(evidence,plan)&&await authorize(scope),"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  if(plan.verificationMode===STANDALONE_RENDER_SMOKE_MODE)return Object.freeze({state:"database-runtime-smoke-verified-unpromoted" as const,projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId,snapshotSha256,artifactSha256:evidence.artifactSha256,functionalVerification:null,privateApiVerification:null,smokeEvidence:standaloneRenderSmokeEvidence(),readback:{readbackSha256:plan.readbackSha256,checksPassed:0,state:"skipped" as const},...(evidence.commerceReadVerified?{commerceReadVerified:true as const}:{}),resourceId:migration.resourceId,checkpointSha256:migration.checkpointSha256,workspaceSha256:prepared.workspaceSha256});
  return Object.freeze({state:"database-runtime-readback-verified-unpromoted" as const,projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId,snapshotSha256,artifactSha256:evidence.artifactSha256,functionalVerification:{planSha256:evidence.browserSha256,stepsPassed:evidence.browserSteps},privateApiVerification:evidence.apiSha256===null?null:{planSha256:evidence.apiSha256,stepsPassed:evidence.apiSteps},readback:{readbackSha256:plan.readbackSha256,checksPassed:plan.checks.length},...(evidence.commerceReadVerified?{commerceReadVerified:true as const}:{}),resourceId:migration.resourceId,checkpointSha256:migration.checkpointSha256,workspaceSha256:prepared.workspaceSha256});
 }
 /** Read a terminal, exact browser rejection, not an ambiguous 409. */
 async function observeScopedBrowserRejection(attemptId:string,browserChecks:unknown){
  need(prepared.verificationPlan?.plan.format===1,"APP_DATABASE_RUNTIME_PLAN_DENIED");
  const migration=await observeScopedMigration(attemptId);
  need(migration,"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  const {scope,authorize}=scopedAttempt(attemptId);
  need(prepared.verificationPlan,"APP_DATABASE_RUNTIME_PLAN_DENIED");
  const plan=runtimeVerificationPlan(prepared.verificationPlan.plan,commerceRequired),checks=parseBrowserFunctionalChecks(browserChecks),browserSha256=sha(JSON.stringify(checks));
  need(plan.browserSha256===browserSha256&&await authorize(scope));
  const journal=await client.buildRun.findFirst({where:{id:`runtime:${attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"test",provider:"zoebuild-verification-runtime-v1",status:"failed"},select:{meta:true,completedAt:true}});
  const meta=journal?.meta;
  need(journal?.completedAt&&meta&&typeof meta==="object"&&!Array.isArray(meta)&&meta.kind==="zoebuild-verification-runtime-v1"&&meta.ownerId===scope.ownerId&&meta.resourceId===migration.resourceId&&meta.snapshotSha256===snapshotSha256&&meta.checkpointSha256===prepared.checkpointSha256&&meta.operationId===prepared.operationId&&typeof meta.bindingFingerprint==="string"&&/^[a-f0-9]{64}$/.test(meta.bindingFingerprint)&&meta.browserSha256===browserSha256&&meta.apiSha256===plan.apiSha256&&meta.commerceRequired===plan.commerceRequired&&meta.readbackSha256===plan.readbackSha256&&!("evidence" in meta),"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  const rejection=parseRuntimeBrowserRejection(meta.rejection);
  need(rejection&&rejection.browserSha256===browserSha256&&rejection.failedStep<checks.length&&await authorize(scope),"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  return Object.freeze({attemptId,snapshotSha256,artifactSha256:rejection.artifactSha256,browserSha256,failedStep:rejection.failedStep,checks,...(rejection.observation?{observation:rejection.observation}:{})});
 }
 let runtimeStarted=false;
 async function executeScopedRuntime(attemptId:string,browserChecks:unknown,onProgress?:(progress:import("@zoeskoul/build-executor-contracts").WorkerProgress)=>Promise<void>){
  const recovered=await observeScopedRuntime(attemptId,browserChecks);
  if(recovered)return recovered;
  need(!runtimeStarted,"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");runtimeStarted=true;
  const {scope,authorize}=scopedAttempt(attemptId);
  const checks=parseBrowserFunctionalChecks(browserChecks);
  need(await authorize(scope));
  // Browser plan is bound to the authenticated draft; it does not alter migration snapshot bytes.
  need(prepared.verificationPlan,"APP_DATABASE_RUNTIME_PLAN_DENIED");
  const receipt=await executeScopedVerificationRuntimeAtRunner({ownerId:scope.ownerId,attemptId,request:{...request,browserChecks:checks},verificationPlan:prepared.verificationPlan.plan,...(commerceRequired?{commerceRequired}:{}),assertAuthorized:async()=>{need(await authorize(scope));},...(onProgress?{onProgress}:{})});
  const observed=await observeScopedRuntime(attemptId,checks);
  need(observed&&observed.state===receipt.state&&observed.artifactSha256===receipt.artifactSha256&&isDeepStrictEqual(observed.functionalVerification,receipt.functionalVerification)&&isDeepStrictEqual(observed.privateApiVerification,receipt.privateApiVerification)&&isDeepStrictEqual(observed.readback,receipt.readback)&&(observed.state!=="database-runtime-smoke-verified-unpromoted"||(receipt.state==="database-runtime-smoke-verified-unpromoted"&&isDeepStrictEqual(observed.smokeEvidence,receipt.smokeEvidence))),"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  return observed;
 }
 /** One synthetic debugging allocation for an exact confirmed rejected parent.
  * Migrations use the existing independent cluster and signed worker. No source
  * database is copied. This child cannot satisfy final verification or apply. */
 async function executeScopedBrowserDebug(parentAttemptId:string,browserChecks:unknown,args:Readonly<{
  authority:import("@zoeskoul/ai-client/workflow").Authority;userRequest:string;assertFunding:()=>Promise<void>;
  generate:(request:AiJsonRequest,ordinal:number,attemptId:string)=>Promise<Readonly<{text:string}>>;
  onActivity?:(attemptId:string,activity:ZoeBrowserDebugActivity)=>void;
 }>){
  need(!commerceRequired,"APP_DATABASE_COMMERCE_DEBUG_UNAVAILABLE");
  await args.assertFunding();
  const rejection=await observeScopedBrowserRejection(parentAttemptId,browserChecks);
  need(rejection,"APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
  const attemptId=syntheticBrowserDebugAttemptId(parentAttemptId),{scope,authorize}=scopedAttempt(attemptId);
  const marker={parentAttemptId,executionId:input.executionId,checkpointSha256:prepared.checkpointSha256,operationId:prepared.operationId};
  need(await authorize(scope));
  if(await observeClosedSyntheticBrowserDebug(client,scope,marker)){await assertAuthorizedCandidate();return undefined;}
  const assertAuthorized=async()=>{await args.assertFunding();need(await authorize(scope)&&await readSyntheticDebugAdmission(client,scope,marker),"APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");};
  const admin=configuredStandaloneDatabaseAdmin(process.env);await verifyStandaloneDatabaseAdmission(client,admin);
  need(await authorize(scope)&&!await client.buildResource.findFirst({where:resourceWhere(attemptId),select:{id:true}})&&!await client.buildRun.findFirst({where:{id:attemptId},select:{id:true}}),"APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
  await beginSyntheticBrowserDebug(client,scope,marker);
  await assertAuthorized();
  const allocation=await ensureVerificationDatabase({scope,authorize:async candidate=>{
   try{await assertAuthorized();return await authorize(candidate);}catch{return false;}
  },journal:createStandaloneDatabaseJournal(client,undefined,undefined,{scope,...marker}),connect:admin.connect,fence:admin.fence});
  need(allocation.state==="ready"&&allocation.resourceId,"APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
  await assertAuthorized();
  const migration=await executeScopedVerificationMigrationAtRunner({ownerId:scope.ownerId,attemptId,request});
  need(migration.state==="migration-history-verified"&&migration.projectId===scope.projectId&&migration.sourceVersion===scope.sourceVersion&&migration.attemptId===attemptId&&migration.snapshotSha256===scope.snapshotSha256&&await readSucceeded(scope,allocation.resourceId),"APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
  await assertAuthorized();
  const checks=parseBrowserFunctionalChecks(browserChecks),journal=createSyntheticDebugCommandJournal(client,scope,marker);
  let latest:BrowserDebugObservation|undefined;
  const agent=createZoeBrowserDebugAgent({identity:{attemptId,snapshotSha256:scope.snapshotSha256,executionId:marker.executionId},userRequest:args.userRequest,checks,
   ...journal,assertSyntheticAdmission:async identity=>{await assertAuthorized();await journal.assertSyntheticAdmission(identity);},
   generate:async(request,ordinal)=>{await assertAuthorized();return args.generate(request,ordinal,attemptId);},onActivity:activity=>args.onActivity?.(attemptId,activity)},args.authority);
  const result=await executeScopedBrowserDebugAtRunner({ownerId:scope.ownerId,attemptId,request:{...request,browserChecks:checks},assertAuthorized,
   nextCommand:async observation=>{latest={...observation,jpeg:null};return agent.nextCommand(observation);}});
  need(result.snapshotSha256===scope.snapshotSha256&&result.attemptId===attemptId,"APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
  await agent.confirmClosed();
  await assertAuthorizedCandidate();
  need(latest,"APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
  return Object.freeze({attemptId,observation:latest});
 }
 /** Private ticket issuer; no dispatch or allocation here. An exact fresh
  * verification result is mandatory. The ticket never enters the chat or
  * generic build response. The future orchestrator must call this method
  * with explicit initial-development authorization and an active execution. */
 async function issueScopedDevelopmentMigration(verificationAttemptId:string,browserChecks:unknown,developmentAttemptId:string){
  const verified=await observeScopedRuntime(verificationAttemptId,browserChecks);
  need(verified,"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  await assertAuthorizedCandidate();
  const {issueInitialDevelopmentMigrationTicket,issueTrustedDevelopmentMigrationTicket}=await import("./standaloneDevelopmentMigrationAuthority");
  if(copyPlan){need(existingDevelopmentEligible);return issueTrustedDevelopmentMigrationTicket(client,prepared,input.executionId,developmentAttemptId);}
  return issueInitialDevelopmentMigrationTicket(client,prepared,input.executionId,developmentAttemptId);
 }
 /** Private promotion bridge. Never dispatch or allocate on this path. The
  * existing writer owns the source CAS, history, managed media and checkpoint
  * transaction. No route calls it until development DB lifecycle is ready. */
 async function saveScopedSourcePromotion(attemptId:string,browserChecks:unknown){
  need(!copyPlan||existingDevelopmentEligible,"APP_DATABASE_EXISTING_DATA_DEVELOPMENT_APPLY_REQUIRED");
  const verified=await observeScopedRuntime(attemptId,browserChecks);
  need(verified,"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  await assertAuthorizedCandidate();
  const {issueStandalonePromotionProof,assertStandalonePromotionWorkspace}=await import("./standaloneVerifiedSourcePromotion");
  const proof=issueStandalonePromotionProof({ownerId:prepared.ownerId,buildProjectId:prepared.projectId,operationId:prepared.operationId,baseVersion:prepared.baseVersion,executionId:input.executionId,editsSha256:prepared.editsSha256,checkpointContentSha256:prepared.checkpointSha256,
    attemptId,resourceId:verified.resourceId,snapshotSha256,workspaceSha256:prepared.workspaceSha256,specification:prepared.specification,history,
    evidence:verified.state==="database-runtime-smoke-verified-unpromoted"?{artifactSha256:verified.artifactSha256,browserSha256:STANDALONE_RENDER_SMOKE_SHA256,browserSteps:0,apiSha256:null,apiSteps:0,...verified.smokeEvidence,...(verified.commerceReadVerified?{commerceReadVerified:true as const}:{})}:{artifactSha256:verified.artifactSha256,browserSha256:verified.functionalVerification.planSha256,browserSteps:verified.functionalVerification.stepsPassed,apiSha256:verified.privateApiVerification?.planSha256??null,apiSteps:verified.privateApiVerification?.stepsPassed??0,...(verified.commerceReadVerified?{commerceReadVerified:true as const}:{})},readbackSha256:verified.readback.readbackSha256,readbackCount:verified.readback.checksPassed});
  const commit={ownerId:proof.ownerId,buildProjectId:proof.buildProjectId,operationId:proof.operationId,baseVersion:proof.baseVersion,executionId:proof.executionId,editsSha256:proof.editsSha256,checkpointContentSha256:proof.checkpointContentSha256,nativeMediaApplied:false,standalonePromotion:proof};
  const workspace=structuredClone(prepared.workspace);
  assertStandalonePromotionWorkspace(commit,workspace);
  const {saveBuildProjectSourceCommand,promoteInitialBuildProjectSourceCommand}=await import("@zoeskoul/build-application");
  const {createPrismaBuildProjectSourceWriter}=await import("./saveBuildProjectSource");
  await assertAuthorizedCandidate();
  const writer=createPrismaBuildProjectSourceWriter(client,{agentCommit:commit});
  // The first independently verified database application uses the same initial
  // source command; existing-data evolution retains the positive-version CAS.
  const result=proof.baseVersion===0
    ? await promoteInitialBuildProjectSourceCommand({access:input.access,buildProjectId:proof.buildProjectId,baseVersion:proof.baseVersion,workspace,writer})
    : await saveBuildProjectSourceCommand({access:input.access,buildProjectId:proof.buildProjectId,baseVersion:proof.baseVersion,workspace,writer});
  need(result?.sourceVersion===proof.baseVersion+1&&result.changed,"APP_DATABASE_SOURCE_PROMOTION_RECONCILIATION_REQUIRED");
  return {state:"verified-source-saved" as const,sourceVersion:result.sourceVersion,snapshotSha256,attemptId};
 }
 /** Exact initial or existing-data apply. A succeeded journal may resume source
  * promotion; ambiguous or unfinished DDL remains fenced. */
 async function assertScopedInitialDevelopmentAdmission(verificationAttemptId:string,developmentAttemptId:string,checkOwner:()=>Promise<void>){
  const scope={ownerId:prepared.ownerId,projectId:prepared.projectId,sourceVersion:prepared.baseVersion};
  await checkOwner();await assertAuthorizedCandidate();
  const {developmentMigrationAuthorityKey}=await import("./standaloneDevelopmentMigrationTicket");
  const recoveryGeneration=await resolveStandaloneRecoveryGeneration(client,{...scope,snapshotSha256,operationId:input.operationId},prepared.verificationPlan);
  need(!!developmentMigrationAuthorityKey(process.env)&&(!prepared.savedHasMigrationSql||existingDevelopmentEligible)&&approvedStandaloneDevelopmentApplyAttempt({...scope,snapshotSha256,verificationAttemptId,requested:true,resume:true,planAttemptSha256:prepared.verificationPlan?.planAttemptSha256,recoveryGeneration})===developmentAttemptId&&await readStandaloneDraftProject(client,scope),"APP_DATABASE_DEVELOPMENT_APPLY_DENIED");
  const {DEVELOPMENT_MIGRATION_PROVIDER,hasBlockingDevelopmentMigration,lockDevelopmentMigrationReadiness}=await import("./standaloneDevelopmentMigrationJournal");
  const prior=await client.buildRun.findFirst({where:{buildProjectId:scope.projectId,provider:DEVELOPMENT_MIGRATION_PROVIDER,operation:"migrate",sourceVersion:scope.sourceVersion},select:{id:true}});
  if(prior){
   const admin=configuredStandaloneDatabaseAdmin(process.env);
   const binding=await client.$transaction(tx=>lockDevelopmentMigrationReadiness(tx,{...scope,snapshotSha256,history,applicationSystemId:admin.fence.applicationSystemId}));
   need(binding.id===`development:${developmentAttemptId}`&&JSON.stringify(binding.expected.baseline)===JSON.stringify(baseline),"APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");
   await checkOwner();await assertAuthorizedCandidate();
   return {kind:"promotion-only" as const,binding};
  }
  need(!await hasBlockingDevelopmentMigration(client,scope.projectId,scope.sourceVersion),"APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");
  return {kind:copyPlan?"existing" as const:"initial" as const};
 }
 async function applyScopedInitialDevelopment(verificationAttemptId:string,browserChecks:unknown,developmentAttemptId:string,checkOwner:()=>Promise<void>,beforePromotion:()=>Promise<void>){
  const scope={ownerId:prepared.ownerId,projectId:prepared.projectId,sourceVersion:prepared.baseVersion};
  const approved=async()=>approvedStandaloneDevelopmentApplyAttempt({...scope,snapshotSha256,verificationAttemptId,requested:true,resume:true,planAttemptSha256:prepared.verificationPlan?.planAttemptSha256,recoveryGeneration:await resolveStandaloneRecoveryGeneration(client,{...scope,snapshotSha256,operationId:input.operationId},prepared.verificationPlan)})===developmentAttemptId;
  const current=async()=>{await checkOwner();await assertAuthorizedCandidate();need(await approved()&&(!prepared.savedHasMigrationSql||existingDevelopmentEligible)&&await readStandaloneDraftProject(client,scope),"APP_DATABASE_DEVELOPMENT_APPLY_DENIED");};
  const verify=async()=>{await current();need(await observeScopedRuntime(verificationAttemptId,browserChecks),"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");};
  const {hasBlockingDevelopmentMigration,lockDevelopmentMigrationReadiness}=await import("./standaloneDevelopmentMigrationJournal");
  const {ensureDevelopmentDatabase}=await import("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator");
  const admin=configuredStandaloneDatabaseAdmin(process.env);
  const authorize=async(candidate:typeof scope)=>{try{if(candidate.ownerId!==scope.ownerId||candidate.projectId!==scope.projectId||candidate.sourceVersion!==scope.sourceVersion)return false;await current();return !await hasBlockingDevelopmentMigration(client,scope.projectId,scope.sourceVersion);}catch{return false;}};
  const admission=await assertScopedInitialDevelopmentAdmission(verificationAttemptId,developmentAttemptId,checkOwner);
  if(admission.kind==="promotion-only"){
   const expected=admission.binding.expected;
   return runVerifiedDevelopmentPromotionRecovery({verify,
    confirm:async()=>{
     await verifyStandaloneDatabaseAdmission(client,admin);
     const confirmBinding=async()=>{
      await current();
      const b=await client.$transaction(tx=>lockDevelopmentMigrationReadiness(tx,{...scope,snapshotSha256,history,applicationSystemId:admin.fence.applicationSystemId}));
      need(b.id===admission.binding.id&&b.expected.resourceId===expected.resourceId&&b.expected.allocationId===expected.allocationId&&b.expected.authorityFingerprint===expected.authorityFingerprint,"APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");
      return b;
     };
     await confirmBinding();
     const {deriveAppDatabaseNames}=await import("@zoeskoul/db");
     const database=deriveAppDatabaseNames(scope.projectId,"development",expected.allocationId).database;
     const plan=await observeDevelopmentMigrationPlan({scope,admin,database,allocationId:expected.allocationId,baseline:history,target:history,authorize:async()=>{try{await confirmBinding();return true;}catch{return false;}}});
     need(plan.kind==="unchanged","APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");
     await confirmBinding();
    },beforePromotion:async()=>{await beforePromotion();await current();},promote:()=>saveScopedSourcePromotion(verificationAttemptId,browserChecks)});
  }
  return runInitialDevelopmentApply({verify,admit:async()=>{need((await assertScopedInitialDevelopmentAdmission(verificationAttemptId,developmentAttemptId,checkOwner)).kind===(copyPlan?"existing":"initial"),"APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");},
   allocate:async()=>{await verifyStandaloneDatabaseAdmission(client,admin);
    if(copyPlan){const rows=await client.buildResource.findMany({where:{buildProjectId:scope.projectId,type:"database",provider:PROVIDER,config:{path:["environment"],equals:"development"}},select:{id:true,status:true}});need(rows.length===1&&rows[0]?.status==="ready");return rows[0]!.id;}
    const allocation=await ensureDevelopmentDatabase({scope,authorize,journal:createStandaloneDatabaseJournal(client),connect:admin.connect,fence:admin.fence});need(allocation.state==="ready","APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");return allocation.resourceId;},
   issue:async()=>{const issued=await issueScopedDevelopmentMigration(verificationAttemptId,browserChecks,developmentAttemptId);need(issued.attemptId===developmentAttemptId&&issued.snapshotSha256===snapshotSha256);return issued.ticket;},
   dispatch:async(ticket)=>{await current();const {executeScopedDevelopmentMigrationAtRunner}=await import("./buildExecutorValidation");await executeScopedDevelopmentMigrationAtRunner({ownerId:scope.ownerId,attemptId:developmentAttemptId,ticket,request});},
   confirm:async(resourceId)=>{const binding=await client.$transaction(tx=>lockDevelopmentMigrationReadiness(tx,{...scope,snapshotSha256,history,applicationSystemId:admin.fence.applicationSystemId}));need(binding.id===`development:${developmentAttemptId}`&&binding.expected.resourceId===resourceId,"APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");},
   beforePromotion:async()=>{await beforePromotion();await current();},promote:()=>saveScopedSourcePromotion(verificationAttemptId,browserChecks)});
 }
 return Object.freeze({state:"migration-candidate-unverified" as const,ownerId:prepared.ownerId,projectId:prepared.projectId,sourceVersion:prepared.baseVersion,checkpointSha256:prepared.checkpointSha256,workspaceSha256:prepared.workspaceSha256,snapshotSha256,migrationCount:history.length,initialDevelopmentEligible:!prepared.savedHasMigrationSql&&copyPlan===null,existingDevelopmentEligible,verificationPlan:prepared.verificationPlan,executeScopedCompilerPreflight,observeScopedMigration,canResumeCopiedMigration,executeScopedMigration,observeScopedRuntime,observeScopedBrowserRejection,executeScopedRuntime,executeScopedBrowserDebug,issueScopedDevelopmentMigration,saveScopedSourcePromotion,assertScopedInitialDevelopmentAdmission,applyScopedInitialDevelopment});
}
