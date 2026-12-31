import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {resolveAuthorityPlatformIdentity} from "../../../scripts/zoebuild-worker-platform-identity.cjs";
import "server-only";
import {configuredStandaloneDatabaseTransport} from "./standaloneDatabaseTransport";
import {assertIndependentRuntimePrivileges} from "@zoeskoul/db";
import {isDeepStrictEqual} from "node:util";
import type {RuntimeRunScope} from "./standaloneVerificationRuntimeJournal";
import type {ExistingDataCopyPlan} from "./standaloneExistingDataVerification";
import { timingSafeEqual } from "node:crypto";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { configuredStandaloneDatabaseAdmin, createStandaloneDatabaseCredentialResolver, verifyStandaloneDatabaseAdmission, type DatabaseScope, type VerificationDatabaseScope } from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import { admitVerificationMigration, claimVerificationMigration, readVerificationMigrationRun, completeVerificationMigration, parseExpectedMigrationHistory, verificationMigrationBindingFingerprint, verificationRuntimeBindingFingerprint } from "./standaloneVerificationMigrationJournal";
import {parseSyntheticDebugMarker,readSyntheticDebugAdmission} from "./standaloneSyntheticBrowserDebug";
import {readActiveStandaloneRuntimePlan} from "./standaloneActiveRuntimePlan";
import {claimVerificationRuntime,verificationRuntimeRunning,completeVerificationRuntime,parseRuntimeEvidence,parseRuntimeBrowserRejection,rejectVerificationRuntime,closeSyntheticBrowserDebugRuntime,closeVerificationRelayFailure,parseRuntimeRelayFailure,type RuntimeRelayFailure,type RuntimeBrowserRejection,type RuntimeEvidence} from "./standaloneVerificationRuntimeJournal";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";

const PROVIDER="zoebuild-independent-postgres-v1";
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const ATTEMPT=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
type VerificationScope=Readonly<{projectId:string;sourceVersion:number;attemptId:string;snapshotSha256:string}>;
type Request=VerificationScope & Readonly<{actorKey:string} & ({action:"resolve"}|{action:"runtime-resolve"|"runtime-debug-resolve";browserSha256:string}|{action:"authorize";bindingFingerprint:string}|{action:"runtime-authorize"|"runtime-debug-authorize";bindingFingerprint:string}|{action:"runtime-debug-close"}|{action:"admit";history:NonNullable<ReturnType<typeof parseExpectedMigrationHistory>>}|{action:"complete"}|{action:"runtime-complete";evidence:RuntimeEvidence}|{action:"runtime-relay-failure";failure:RuntimeRelayFailure}|{action:"runtime-reject";rejection:RuntimeBrowserRejection})>;
const equal=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
export function parseStandaloneVerificationDatabaseRequest(value:unknown):Request|null {
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(typeof v.actorKey!=="string"||!/^u:[a-f0-9]{64}$/.test(v.actorKey)||typeof v.projectId!=="string"||!ID.test(v.projectId)||typeof v.sourceVersion!=="number"||!Number.isSafeInteger(v.sourceVersion)||v.sourceVersion<0||typeof v.attemptId!=="string"||!ATTEMPT.test(v.attemptId)||typeof v.snapshotSha256!=="string"||!SHA.test(v.snapshotSha256))return null;
 const scope={actorKey:v.actorKey,projectId:v.projectId,sourceVersion:v.sourceVersion,attemptId:v.attemptId,snapshotSha256:v.snapshotSha256};
 if(v.action==="admit"&&Object.keys(v).length===7){const history=parseExpectedMigrationHistory(v.history);return history?{...scope,action:"admit",history}:null;}
 if(v.action==="runtime-complete"&&Object.keys(v).length===7){const evidence=parseRuntimeEvidence(v.evidence);return evidence&&!evidence.commerceReadVerified?{...scope,action:"runtime-complete",evidence}:null;}
 if(v.action==="runtime-relay-failure"&&Object.keys(v).length===7){const failure=parseRuntimeRelayFailure(v.failure);return failure?{...scope,action:"runtime-relay-failure",failure}:null;}
 if(v.action==="runtime-reject"&&Object.keys(v).length===7){const rejection=parseRuntimeBrowserRejection(v.rejection);return rejection?{...scope,action:"runtime-reject",rejection}:null;}
 if(v.action==="complete"&&Object.keys(v).length===6)return {...scope,action:"complete"};
 if(v.action==="resolve"&&Object.keys(v).length===6)return {...scope,action:"resolve"};
 if(v.action==="runtime-debug-close"&&Object.keys(v).length===6)return {...scope,action:v.action};
 if((v.action==="runtime-resolve"||v.action==="runtime-debug-resolve")&&Object.keys(v).length===7&&typeof v.browserSha256==="string"&&SHA.test(v.browserSha256))return {...scope,action:v.action,browserSha256:v.browserSha256};
 if((v.action==="authorize"||v.action==="runtime-authorize"||v.action==="runtime-debug-authorize")&&Object.keys(v).length===7&&typeof v.bindingFingerprint==="string"&&SHA.test(v.bindingFingerprint))return {...scope,action:v.action,bindingFingerprint:v.bindingFingerprint};
 return null;
}
/** No general provisioning or migration access. The exact owned resource
 * and durable journal must be ready; no operator-selected scope is required. */
export function standaloneVerificationDatabaseAllowed(scope:VerificationScope,env:Readonly<Record<string,string|undefined>>=process.env) {
 return ID.test(scope.projectId)&&Number.isSafeInteger(scope.sourceVersion)&&scope.sourceVersion>=0&&ATTEMPT.test(scope.attemptId)&&SHA.test(scope.snapshotSha256)&&typeof env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET==="string"&&env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET.length>=32;
}
export async function resolveStandaloneVerificationDatabaseAuthority(value:unknown,env:Readonly<Record<string,string|undefined>>=process.env){
 const input=parseStandaloneVerificationDatabaseRequest(value);
 if(!input||!standaloneVerificationDatabaseAllowed(input,env))return null;
 const debugRuntime=input.action==="runtime-debug-resolve"||input.action==="runtime-debug-authorize"||input.action==="runtime-debug-close";
 const runtime=debugRuntime||input.action==="runtime-resolve"||input.action==="runtime-authorize"||input.action==="runtime-complete"||input.action==="runtime-reject"||input.action==="runtime-relay-failure";
 const runtimeEnabled=()=>standaloneVerificationDatabaseAllowed(input,env);
 // Fixed stage vocabulary only. Do not log credentials, SQL, user data,
 // source, exception strings or connection details. Only complete is traced.
 const completionStarted=performance.now();
 let completionStage:"authority-binding"|"copy-preservation"|"history-and-privileges"|"journal-confirmed"="authority-binding";
 let completionOutcome:"unconfirmed"|"completed"="unconfirmed";
 try{
  const admin=configuredStandaloneDatabaseAdmin(env),secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET!;
  const awaitPublicationPlan=async(scope:VerificationDatabaseScope)=>(await import("./hostedPublicationDatabasePlan")).readHostedPublicationDatabasePlan(prisma,scope);
  const readBinding=async()=>{
   if(!standaloneVerificationDatabaseAllowed(input,env)||(runtime&&!runtimeEnabled()))return null;
   const platformIdentity=resolveAuthorityPlatformIdentity(env);if(!platformIdentity)return null;
   const [identity]=await prisma.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()=${platformIdentity.database} AND current_schema()='public' AND inet_server_port()=${platformIdentity.port} AND (${platformIdentity.role}::text IS NULL OR (current_user::text=${platformIdentity.role}::text AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int)) AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${admin.fence.platformSystemId} FROM pg_control_system()) AND (SELECT count(*)=2 FROM "_prisma_migrations" WHERE migration_name IN ('20261204200000_zoebuild_independent_database_journal','20261205010000_zoebuild_verification_database_journal') AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok`;
   if(identity?.ok!==true)return null;
   const project=await prisma.buildProject.findFirst({where:{id:input.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:input.sourceVersion}},select:{status:true,codeProject:{select:{ownerId:true}},resources:{where:{type:"database",provider:PROVIDER,config:{path:["environment"],equals:"verification"},AND:[{config:{path:["attemptId"],equals:input.attemptId}}]},select:{id:true,status:true,providerRef:true,secretRef:true,config:true}}}});
   if(!project||!equal(input.actorKey,await requireRunnerActorKey(project.codeProject.ownerId))||project.resources.length!==1||!standaloneVerificationDatabaseAllowed(input,env)||(runtime&&!runtimeEnabled()))return null;
   const row=project.resources[0]!,c=row.config;
   if(row.status!=="ready"||typeof row.providerRef!=="string"||!/^[a-f0-9]{32}$/.test(row.providerRef)||typeof row.secretRef!=="string"||!row.secretRef.startsWith("zoebuild-secret:v1:")||!c||typeof c!=="object"||Array.isArray(c)||c.schemaVersion!==1||c.environment!=="verification"||c.ownerId!==project.codeProject.ownerId||c.clusterSystemId!==admin.fence.applicationSystemId||c.allocationId!==row.providerRef||c.attemptId!==input.attemptId||c.snapshotSha256!==input.snapshotSha256||c.sourceVersion!==input.sourceVersion||typeof c.expiresAtMs!=="number"||!Number.isSafeInteger(c.expiresAtMs)||c.expiresAtMs<=Date.now()||typeof c.database!=="string"||!/^zb_[a-f0-9]{40}$/.test(c.database)||typeof c.migrationSecretRef!=="string"||!c.migrationSecretRef.startsWith("zoebuild-secret:v1:")||c.migrationSecretRef===row.secretRef)return null;
   const scope:VerificationDatabaseScope={ownerId:project.codeProject.ownerId,projectId:input.projectId,sourceVersion:input.sourceVersion,attemptId:input.attemptId,snapshotSha256:input.snapshotSha256};
   const publication="publicationOperationId" in c;
   if(publication&&(scope.sourceVersion<1||c.publicationOperationId!==scope.attemptId||!("existingDataVerification" in c)||"syntheticBrowserDebug" in c))return null;
   if(!publication&&project.status!=="draft")return null;
   const activeForScope=()=>publication?(awaitPublicationPlan(scope)):readActiveStandaloneRuntimePlan(prisma,scope,env);
   if(scope.sourceVersion===0){
    if(!await (await import("./initialWorkspaceAuthority")).readActiveInitialWorkspaceExecution(prisma,{ownerId:scope.ownerId,buildProjectId:scope.projectId}))return null;
    // The zero-head candidate must have the exact funded, sealed plan and HMAC
    // attempt before even the migration authority opens a journal or vault.
    if("existingDataVerification" in c)return null;
    if(!("syntheticBrowserDebug" in c)&&!await readActiveStandaloneRuntimePlan(prisma,scope,env))return null;
    // A synthetic child is admitted below through its exact rejected parent,
    // sealed checkpoint and live child journal, never the ordinary plan ID.
   }
   let copyPlan:ExistingDataCopyPlan|null=null,publicationBindingSha256:string|undefined;
   const debug="syntheticBrowserDebug" in c?parseSyntheticDebugMarker(c.syntheticBrowserDebug):null;
   if("syntheticBrowserDebug" in c&&(!debug||"existingDataVerification" in c||!await readSyntheticDebugAdmission(prisma,scope,debug,env)))return null;
   // Never grant ordinary verification credentials or completion for a debug allocation.
   if(runtime&&debugRuntime!==!!debug)return null;
   // The immutable resource marks attempts that must not use empty verification.
   // This guard is rechecked on every credential handoff and authority poll.
   if("existingDataVerification" in c){
    const {parseExistingDataCopyPlan,readExistingDataCopy}=await import("./standaloneExistingDataVerification");
    copyPlan=parseExistingDataCopyPlan(c.existingDataVerification);
    const active=await activeForScope();
    if(!copyPlan||!active||(publication&&(!("publicationBindingSha256" in active)||!isDeepStrictEqual(copyPlan,active.copyPlan)))||!await readExistingDataCopy(prisma,scope,row.id,row.providerRef,copyPlan,env)||!isDeepStrictEqual(active,await activeForScope()))return null;
    if(publication){if(!("publicationBindingSha256" in active)||!/^[a-f0-9]{64}$/.test(active.publicationBindingSha256))return null;publicationBindingSha256=active.publicationBindingSha256;}
   }
   const fingerprint=verificationMigrationBindingFingerprint(scope,{id:row.id,providerRef:row.providerRef,secretRef:row.secretRef,migrationSecretRef:c.migrationSecretRef,database:c.database,clusterSystemId:c.clusterSystemId,expiresAtMs:c.expiresAtMs},secret,copyPlan??undefined,publicationBindingSha256);
   return {scope,resourceId:row.id,allocationId:row.providerRef,database:c.database,expiresAtMs:c.expiresAtMs,fingerprint,copyPlan,debug,publication};
  };
  const initial=await readBinding();if(!initial)return null;
  const activeFor=async()=>initial.publication?awaitPublicationPlan(initial.scope):initial.debug?(await readSyntheticDebugAdmission(prisma,initial.scope,initial.debug,env))?.active??null:readActiveStandaloneRuntimePlan(prisma,initial.scope,env);
  const activePlan=runtime?await activeFor():null;
  const runtimePlan=activePlan?.plan??null;
  if(runtime&&(!runtimePlan||(debugRuntime&&(runtimePlan.commerceRequired||runtimePlan.verificationMode))||((input.action==="runtime-resolve"||input.action==="runtime-debug-resolve")&&runtimePlan.browserSha256!==input.browserSha256)))return null;
  // Independently derive the saved baseline from the owned source. A trusted
  // Runner cannot silently verify an existing app against an empty allocation.
  // Cheap authority polls retain their existing binding/journal checks.
  if(input.action!=="authorize"&&input.action!=="runtime-authorize"&&input.action!=="runtime-debug-authorize"){
   const {createPrismaBuildProjectReader}=await import("./readBuildProjects");
   const {pathOf}=await import("@zoeskoul/learner-workspace/ide/fsTree");
   const {expectedStandaloneDevelopmentHistory}=await import("./standaloneDevelopmentSchemaAdmission");
   const saved=await createPrismaBuildProjectReader(prisma,{allowUncommitted:true}).getOwnedBuildProject(initial.scope.ownerId,initial.scope.projectId);
   if(!saved||saved.buildProjectId!==initial.scope.projectId||saved.sourceVersion!==initial.scope.sourceVersion||(initial.publication?saved.status==="archived":saved.status!=="draft")||saved.stackId!=="tanstack-start-v1"||saved.specification?.stackId!=="tanstack-start-v1")return null;
   const files=saved.workspace.nodes.flatMap(n=>n.kind==="file"&&!n.binary?[{path:pathOf(saved.workspace.nodes,n.id),content:n.content}]:[]);
   const baseline=files.some(f=>f.path.startsWith("prisma/migrations/")&&f.path.endsWith("/migration.sql"))?expectedStandaloneDevelopmentHistory(files):[];
   // The synthetic child runs the full candidate history on an empty DB.
   // Only the immutable, active rejected-parent binding above permits this exception.
   if(!initial.debug&&!isDeepStrictEqual(baseline,initial.copyPlan?.baseline??[]))return null;
   const current=await readBinding();if(!current||current.publication!==initial.publication||!equal(current.fingerprint,initial.fingerprint)||!isDeepStrictEqual(current.copyPlan,initial.copyPlan))return null;
  }
  const runScope={...initial.scope,resourceId:initial.resourceId,bindingFingerprint:initial.fingerprint};
  if(input.action==="admit"){
   if(initial.copyPlan&&!isDeepStrictEqual(initial.copyPlan.target,input.history))return null;
   await admitVerificationMigration(prisma,runScope,input.history);
   return {ok:true as const};
  }
  if(input.action==="complete"){
   const authorize=async()=>{const current=await readBinding();return !!current&&current.publication===initial.publication&&equal(current.fingerprint,initial.fingerprint)&&isDeepStrictEqual(current.copyPlan,initial.copyPlan);};
   if(initial.copyPlan){
    completionStage="copy-preservation";
    const run=await readVerificationMigrationRun(prisma,runScope,"running");
    if(!run||!isDeepStrictEqual(run.history,initial.copyPlan.target))return null;
    const {assertCopiedMigrationPreserved}=await import("./standaloneExistingDataVerification");
    await assertCopiedMigrationPreserved({client:prisma,scope:initial.scope,resourceId:initial.resourceId,allocationId:initial.allocationId,admin,plan:initial.copyPlan,env,authorize});
   }
   completionStage="history-and-privileges";
   await completeVerificationMigration(prisma,runScope,admin,initial.database,initial.allocationId,authorize);
   completionStage="journal-confirmed";
   completionOutcome="completed";
   return {ok:true as const};
  }
  if(input.action==="authorize")return equal(input.bindingFingerprint,initial.fingerprint)&&await readVerificationMigrationRun(prisma,runScope,"running")?{ok:true as const}:null;
  // Runtime authority is distinct from migration authority. A successful
  // migration journal is necessary, not proof of application behavior.
  // Migration and runtime share the endpoint, but the latter requires the
  // exact running execution and checkpoint in its durable journal identity.
  const runtimeFingerprint=verificationRuntimeBindingFingerprint(initial.fingerprint,runtimePlan,secret);
  const runtimeRunScope:RuntimeRunScope=activePlan&&"publicationBindingSha256" in activePlan?{...runScope,bindingFingerprint:runtimeFingerprint,publicationBindingSha256:activePlan.publicationBindingSha256,operationId:activePlan.operationId}:{...runScope,bindingFingerprint:runtimeFingerprint,executionId:activePlan?.executionId??"",checkpointSha256:activePlan?.checkpointSha256??"",operationId:activePlan?.operationId??""};
  const commerceCurrent=async(requireRead=false)=>!runtimePlan?.commerceRequired||(await (await import("../commerce/candidateCommerceAuthority")).candidateCommerceGrantCurrent({actorKey:input.actorKey,projectId:input.projectId,sourceVersion:input.sourceVersion,verificationId:input.attemptId,snapshotSha256:input.snapshotSha256},initial.scope.ownerId,requireRead));
  const runtimeCurrent=async()=>{const current=await readBinding();const plan=await activeFor();return !!current&&current.publication===initial.publication&&equal(current.fingerprint,initial.fingerprint)&&!!activePlan&&!!plan&&isDeepStrictEqual(plan,activePlan)&&!!await readVerificationMigrationRun(prisma,runScope,"succeeded")&&await commerceCurrent();};
  if(runtime){
   if(!await readVerificationMigrationRun(prisma,runScope,"succeeded"))return null;
   if(!runtimePlan)return null;
   if(input.action==="runtime-authorize"||input.action==="runtime-debug-authorize")return equal(input.bindingFingerprint,runtimeFingerprint)&&runtimeEnabled()&&initial.expiresAtMs>Date.now()&&await runtimeCurrent()&&await verificationRuntimeRunning(prisma,runtimeRunScope,runtimePlan)?{ok:true as const}:null;
   if(input.action==="runtime-debug-close"){
    if(!initial.debug)return null;
    const debug=await readSyntheticDebugAdmission(prisma,initial.scope,initial.debug,env);
    if(debug?.phase!=="selected"||debug.operation!=="close")return null;
    await verifyStandaloneDatabaseAdmission(prisma,admin);
    await closeSyntheticBrowserDebugRuntime(prisma,runtimeRunScope,runtimePlan,admin,initial.database,initial.allocationId,runtimeCurrent);
    return {ok:true as const};
   }
   if(input.action==="runtime-relay-failure"){
    if(initial.debug)return null;
    await verifyStandaloneDatabaseAdmission(prisma,admin);
    await closeVerificationRelayFailure(prisma,runtimeRunScope,runtimePlan,input.failure,admin,initial.database,initial.allocationId,runtimeCurrent);
    return {ok:true as const};
   }
   if(input.action==="runtime-reject"){
    await verifyStandaloneDatabaseAdmission(prisma,admin);
    await rejectVerificationRuntime(prisma,runtimeRunScope,runtimePlan,input.rejection,admin,initial.database,initial.allocationId,runtimeCurrent);
    return {ok:true as const};
   }
   if(input.action==="runtime-complete"){
    await verifyStandaloneDatabaseAdmission(prisma,admin);
    if(!await commerceCurrent(true))return null;
    const evidence=runtimePlan.commerceRequired?{...input.evidence,commerceReadVerified:true as const}:input.evidence;
    const readback=await completeVerificationRuntime(prisma,runtimeRunScope,runtimePlan,evidence,admin,initial.database,initial.allocationId,async()=>await runtimeCurrent()&&await commerceCurrent(true));
    if(initial.publication){
     if(!await runtimeCurrent()||!("publicationBindingSha256" in runtimeRunScope)||!runtimeRunScope.publicationBindingSha256)return null;
     return {ok:true as const,readback,publicationExport:{operationId:initial.scope.attemptId,snapshotSha256:initial.scope.snapshotSha256,artifactSha256:evidence.artifactSha256}};
    }
    return {ok:true as const,readback};
   }
  }
  const transport=configuredStandaloneDatabaseTransport(env);
  if(!transport)return null;
  const {port,caPem}=transport;
  await verifyStandaloneDatabaseAdmission(prisma,admin);
  if(!runtime)await claimVerificationMigration(prisma,runScope);
  else if(runtimePlan&&await runtimeCurrent()){
   await assertIndependentRuntimePrivileges(admin.connect,admin.fence,{projectId:initial.scope.projectId,environment:"verification",allocationId:initial.allocationId});
   if(!await runtimeCurrent())return null;
   await claimVerificationRuntime(prisma,runtimeRunScope,runtimePlan);
  }else return null;
  const authorize=async(scope:DatabaseScope,purpose:"runtime"|"migration")=>{
   if(purpose!==(runtime?"runtime":"migration")||scope.ownerId!==initial.scope.ownerId||scope.projectId!==initial.scope.projectId||scope.sourceVersion!==initial.scope.sourceVersion||!("attemptId" in scope)||scope.attemptId!==initial.scope.attemptId||!("snapshotSha256" in scope)||scope.snapshotSha256!==initial.scope.snapshotSha256)return false;
   const current=await readBinding();return !!current&&current.publication===initial.publication&&equal(current.fingerprint,initial.fingerprint)&&!!await readVerificationMigrationRun(prisma,runScope,runtime?"succeeded":"running")&&(!runtime||!!runtimePlan&&await runtimeCurrent()&&await verificationRuntimeRunning(prisma,runtimeRunScope,runtimePlan));
  };
  const resolver=createStandaloneDatabaseCredentialResolver(prisma);
  const consume=async(credential:Parameters<Parameters<typeof resolver.withRuntimeCredential>[1]>[0])=>{
   const purpose=runtime?"runtime":"migration";
   if(credential.purpose!==purpose||credential.allocationId!==initial.allocationId||credential.database!==initial.database||credential.username!==initial.database+(runtime?"_r":"_m")||!await authorize(initial.scope,purpose))throw Error("APP_DATABASE_VERIFICATION_AUTHORITY_DENIED");
   return {ok:true as const,bindingFingerprint:runtime?runtimeFingerprint:initial.fingerprint,database:credential.database,username:credential.username,password:credential.password,port,caPem,expiresAtMs:initial.expiresAtMs};
  };
  const credentialRequest={scope:initial.scope,fence:admin.fence,resourceId:initial.resourceId,authorize};
  return runtime?await resolver.withRuntimeCredential(credentialRequest,consume):await resolver.withMigrationCredential(credentialRequest,consume);
 }catch{return null;}
 finally{
  if(input.action==="complete")console.info("[ZOE-DB-MIGRATION-COMPLETION] "+JSON.stringify({projectId:input.projectId,attemptId:input.attemptId,stage:completionStage,outcome:completionOutcome,elapsedMs:Math.round(performance.now()-completionStarted)}));
 }
}
