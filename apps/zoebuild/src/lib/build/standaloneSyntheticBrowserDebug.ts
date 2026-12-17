import "server-only";
import {createHash,randomBytes} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {generationReservationKey} from "./generationFundingIdentity";
import {ZOE_AGENT_MAX_NEXT_STEP} from "./zoeAgentStepBudget";
import {fenceIndependentVerificationDatabase,type Prisma,type PrismaClient} from "@zoeskoul/db";
import {configuredStandaloneDatabaseAdmin,verifyStandaloneDatabaseAdmission,type VerificationDatabaseScope,type SyntheticBrowserDebugAdmission} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {readActiveStandaloneRuntimePlan} from "./standaloneActiveRuntimePlan";
import {assertVerificationAllocationQuiescent,parseRuntimeBrowserRejection,runtimeVerificationPlan} from "./standaloneVerificationRuntimeJournal";
import {parseExpectedMigrationHistory,verificationMigrationBindingFingerprint,verificationRuntimeBindingFingerprint,ordinaryMigrationRecoveryBinding,observeFencedVerificationMigrationHistory,migrationRecoveryProof,RECONCILED_FENCED_MIGRATION} from "./standaloneVerificationMigrationJournal";
import type {ZoeBrowserDebugClaim,ZoeBrowserDebugIdentity} from "./zoeBrowserDebugAgent";
import type {StandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import type {StandaloneBrowserRepairEvidence} from "./zoeStandaloneBrowserRepair";
import type {BrowserDebugCommand} from "@zoeskoul/build-executor-contracts";
const KIND="zoebuild-synthetic-browser-debug-v1";
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v),"utf8").digest("hex");
const denied=()=>Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
function need(ok:unknown):asserts ok {if(!ok)throw denied();}
import {approvedStandaloneMigrationAttempt,isRecoverableSyntheticSelection,readStandaloneDraftProject,RECONCILED_SYNTHETIC_DEBUG,RECONCILED_EXPIRED_RUNTIME,RECONCILED_FENCED_RUNTIME,VERIFICATION_RECOVERY_FENCE,resolveStandaloneRecoveryGeneration,syntheticBrowserDebugAttemptId} from "./zoeStandaloneDraftAuthority";
export {syntheticBrowserDebugAttemptId} from "./zoeStandaloneDraftAuthority";
export type SyntheticDebugMarker=Omit<SyntheticBrowserDebugAdmission,"scope">;
export function parseSyntheticDebugMarker(value:unknown):SyntheticDebugMarker|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="checkpointSha256,executionId,operationId,parentAttemptId"||typeof v.parentAttemptId!=="string"||!UUID.test(v.parentAttemptId)||typeof v.executionId!=="string"||!UUID.test(v.executionId)||typeof v.checkpointSha256!=="string"||!SHA.test(v.checkpointSha256)||typeof v.operationId!=="string"||!/^zb:edit:[A-Za-z0-9_-]{1,48}:[0-9a-f-]{36}$/.test(v.operationId))return null;
 return {parentAttemptId:v.parentAttemptId,executionId:v.executionId,checkpointSha256:v.checkpointSha256,operationId:v.operationId};
}
const identity=(scope:VerificationDatabaseScope,marker:SyntheticDebugMarker)=>({kind:KIND,ownerId:scope.ownerId,snapshotSha256:scope.snapshotSha256,...marker});
const where=(scope:VerificationDatabaseScope)=>({id:`debug:${scope.attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"test" as const,provider:KIND,status:"running" as const});
async function parentAdmission(client:PrismaClient,scope:VerificationDatabaseScope,marker:SyntheticDebugMarker,env:Readonly<Record<string,string|undefined>>=process.env){
 if(scope.attemptId!==syntheticBrowserDebugAttemptId(marker.parentAttemptId)||!marker.operationId.startsWith(`zb:edit:${scope.projectId}:`))return null;
 const active=await readActiveStandaloneRuntimePlan(client,{...scope,attemptId:marker.parentAttemptId},env);
 if(!active||active.executionId!==marker.executionId||active.checkpointSha256!==marker.checkpointSha256||active.operationId!==marker.operationId)return null;
 const row=await client.buildRun.findFirst({where:{id:`runtime:${marker.parentAttemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"test",provider:"zoebuild-verification-runtime-v1",status:"failed"},select:{meta:true}});
 const m=row?.meta;
 if(!m||typeof m!=="object"||Array.isArray(m)||m.kind!=="zoebuild-verification-runtime-v1"||m.ownerId!==scope.ownerId||m.snapshotSha256!==scope.snapshotSha256||m.checkpointSha256!==marker.checkpointSha256||m.operationId!==marker.operationId||m.browserSha256!==active.plan.browserSha256)return null;
 const rejected=parseRuntimeBrowserRejection(m.rejection);
 if(!rejected||rejected.browserSha256!==active.plan.browserSha256||rejected.failedStep>=active.plan.browserSteps)return null;
 return active;
}
/** Read independently on the authority path. No caller-provided marker is a grant. */
export async function readSyntheticDebugAdmission(client:PrismaClient,scope:VerificationDatabaseScope,marker:SyntheticDebugMarker,env:Readonly<Record<string,string|undefined>>=process.env){
 const active=await parentAdmission(client,scope,marker,env);if(!active)return null;
 const row=await client.buildRun.findFirst({where:where(scope),select:{meta:true}}),m=row?.meta;
 if(!m||typeof m!=="object"||Array.isArray(m)||Object.entries(identity(scope,marker)).some(([k,v])=>m[k]!==v)||typeof m.sequence!=="number"||!Number.isSafeInteger(m.sequence)||m.sequence<0||m.sequence>192||!(m.phase==="awaiting"||m.phase==="selecting"||m.phase==="selected"))return null;
 return {active,phase:m.phase,operation:m.operation,sequence:m.sequence};
}
export async function beginSyntheticBrowserDebug(client:PrismaClient,scope:VerificationDatabaseScope,marker:SyntheticDebugMarker){
 need(await parentAdmission(client,scope,marker));
 // Stable child ID; even a failed or partially allocated child cannot be silently replayed.
 await client.buildRun.create({data:{...where(scope),meta:{...identity(scope,marker),phase:"awaiting",sequence:0},startedAt:new Date(),summary:"Isolated synthetic browser debugging"}});
 need(await readSyntheticDebugAdmission(client,scope,marker));
}
export function createSyntheticDebugCommandJournal(client:PrismaClient,scope:VerificationDatabaseScope,marker:SyntheticDebugMarker){
 const id=identity(scope,marker);
 const assertIdentity=(v:ZoeBrowserDebugIdentity)=>need(v.attemptId===scope.attemptId&&v.snapshotSha256===scope.snapshotSha256&&v.executionId===marker.executionId);
 async function read(){
  need(await readSyntheticDebugAdmission(client,scope,marker));
  const row=await client.buildRun.findFirst({where:where(scope),select:{meta:true}}),m=row?.meta;
  need(m&&typeof m==="object"&&!Array.isArray(m)&&Object.entries(id).every(([k,v])=>m[k]===v));
  return m as Prisma.JsonObject;
 }
 async function transition(old:Prisma.JsonObject,next:Prisma.InputJsonObject,closed=false){
  need(await readSyntheticDebugAdmission(client,scope,marker));
  const result=await client.buildRun.updateMany({where:{...where(scope),meta:{equals:old as Prisma.InputJsonObject}},data:{meta:next,...(closed?{status:"succeeded" as const,completedAt:new Date(),summary:"Synthetic browser session closed; application not verified"}:{})}});need(result.count===1);
 }
 return {
  async assertSyntheticAdmission(v:ZoeBrowserDebugIdentity){
   assertIdentity(v);const state=await read();
   const rows=await client.buildResource.findMany({where:{buildProjectId:scope.projectId,type:"database",provider:"zoebuild-independent-postgres-v1",config:{path:["attemptId"],equals:scope.attemptId},status:"ready"},select:{id:true,config:true},take:2});
   const row=rows[0],c=row?.config;
   need(rows.length===1&&row&&c&&typeof c==="object"&&!Array.isArray(c)&&c.environment==="verification"&&c.ownerId===scope.ownerId&&c.snapshotSha256===scope.snapshotSha256&&c.sourceVersion===scope.sourceVersion&&typeof c.expiresAtMs==="number"&&c.expiresAtMs>Date.now()&&!("existingDataVerification" in c)&&hash(parseSyntheticDebugMarker(c.syntheticBrowserDebug))===hash(marker));
   const runtime=await client.buildRun.findFirst({where:{id:`runtime:${scope.attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"test",provider:"zoebuild-verification-runtime-v1"},select:{status:true,meta:true}});
   const m=runtime?.meta;need(m&&typeof m==="object"&&!Array.isArray(m)&&m.resourceId===row.id&&m.ownerId===scope.ownerId&&m.snapshotSha256===scope.snapshotSha256&&m.executionId===marker.executionId&&m.checkpointSha256===marker.checkpointSha256&&m.operationId===marker.operationId&&(runtime?.status==="running"||(runtime?.status==="canceled"&&state.phase==="selected"&&state.operation==="close")));
  },
  async claim(input:Readonly<{identity:ZoeBrowserDebugIdentity;sequence:number;requestSha256:string}>):Promise<ZoeBrowserDebugClaim>{
   assertIdentity(input.identity);const m=await read();need(m.phase==="awaiting"&&m.sequence===input.sequence&&SHA.test(input.requestSha256));
   const ordinal=input.sequence;await transition(m,{...id,phase:"selecting",sequence:input.sequence,ordinal,requestSha256:input.requestSha256});return {ordinal,sequence:input.sequence,requestSha256:input.requestSha256};
  },
  async recordSelection(input:Readonly<{identity:ZoeBrowserDebugIdentity;claim:ZoeBrowserDebugClaim;command:BrowserDebugCommand}>){
   assertIdentity(input.identity);const m=await read();need(m.phase==="selecting"&&m.sequence===input.claim.sequence&&m.ordinal===input.claim.ordinal&&m.requestSha256===input.claim.requestSha256);
   await transition(m,{...id,phase:"selected",sequence:input.claim.sequence,ordinal:input.claim.ordinal,requestSha256:input.claim.requestSha256,operation:input.command.op,commandSha256:hash(input.command)});
  },
  async recordOutcome(input:Readonly<{identity:ZoeBrowserDebugIdentity;sequence:number;outcome:"ok"|"action-failed"|"closed";observationSha256?:string}>){
   assertIdentity(input.identity);const m=await read();need(m.phase==="selected"&&m.sequence===input.sequence);
   if(input.outcome==="closed"){
    need(m.operation==="close"&&await client.buildRun.findFirst({where:{id:`runtime:${scope.attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"test",provider:"zoebuild-verification-runtime-v1",status:"canceled"},select:{id:true}}));
    await transition(m,{...id,phase:"closed",sequence:input.sequence},true);return;
   }
   need(m.operation!=="close"&&typeof input.observationSha256==="string"&&SHA.test(input.observationSha256));
   await transition(m,{...id,phase:"awaiting",sequence:input.sequence+1,lastOutcome:input.outcome,lastObservationSha256:input.observationSha256});
  },
 };
}

/** Only a confirmed closed child can be skipped on resume. Never replay an
 * unfinished paid command. The old execution may have ended, but the exact
 * parent, source, owner, operation, and checkpoint must still match. */
export async function observeClosedSyntheticBrowserDebug(client:PrismaClient,scope:VerificationDatabaseScope,marker:SyntheticDebugMarker){
 const row=await client.buildRun.findFirst({where:{id:`debug:${scope.attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"test",provider:KIND},select:{meta:true,status:true,completedAt:true}});
 if(!row)return false;
 const m=row.meta;
 need(m&&typeof m==="object"&&!Array.isArray(m)&&m.kind===KIND&&m.ownerId===scope.ownerId&&m.snapshotSha256===scope.snapshotSha256&&m.parentAttemptId===marker.parentAttemptId&&m.checkpointSha256===marker.checkpointSha256&&m.operationId===marker.operationId&&typeof m.executionId==="string"&&UUID.test(m.executionId));
 // If the final close was selected and Runner committed cancellation, the
 // paid action is already recorded. Recover only the terminal acknowledgement.
 need((row.status==="succeeded"&&m.phase==="closed"&&row.completedAt)||(row.status==="running"&&m.phase==="selected"&&m.operation==="close"));
 const runtime=await client.buildRun.findFirst({where:{id:`runtime:${scope.attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"test",provider:"zoebuild-verification-runtime-v1",status:"canceled"},select:{meta:true,completedAt:true}});
 const r=runtime?.meta;
 need(runtime?.completedAt&&r&&typeof r==="object"&&!Array.isArray(r)&&r.kind==="zoebuild-verification-runtime-v1"&&r.ownerId===scope.ownerId&&r.snapshotSha256===scope.snapshotSha256&&r.checkpointSha256===marker.checkpointSha256&&r.operationId===marker.operationId&&r.executionId===m.executionId&&!("evidence" in r));
 if(row.status==="running"){
  const result=await client.buildRun.updateMany({where:{...where(scope),meta:{equals:m as Prisma.InputJsonObject}},data:{status:"succeeded",completedAt:new Date(),summary:"Recovered closed synthetic browser session; application not verified",meta:{...identity(scope,{...marker,executionId:m.executionId}),phase:"closed",sequence:m.sequence as number}}});need(result.count===1);
 }
 return true;
}

type RecoveryInput=Omit<VerificationDatabaseScope,"attemptId"> & Readonly<{operationId:string;executionId:string;checkpointSha256:string}>;
type RecoveryBound=Readonly<{snapshotSha256:string;plan:StandaloneDraftVerificationPlan;planAttemptSha256?:string;commerceRequired?:true}>;
type RecoveryEnv=Readonly<Record<string,string|undefined>>;
type RunnerRecoveryScope=Readonly<{ownerId:string;projectId:string;sourceVersion:number;attemptId:string;snapshotSha256:string}>;
export class StandaloneRuntimeRecoveryPending extends Error {
 constructor(readonly reason:"RUNNER_RECOVERY_UNCONFIRMED"|"DATABASE_RECOVERY_FENCE_UNCONFIRMED") {super(reason);this.name="StandaloneRuntimeRecoveryPending";}
}
export async function confirmRunnerQuiescent(input:RunnerRecoveryScope):Promise<boolean>{
 try{
  const [{runnerPost},{requireRunnerActorKey}]=await Promise.all([import("@zoeskoul/platform-server/server/runnerClient"),import("@/lib/server/runnerActorKey")]);
  const scope={requestId:input.attemptId,buildProjectId:input.projectId,sourceVersion:input.sourceVersion},nonce=randomBytes(16).toString("hex");
  const reply=await runnerPost<unknown>("/build/jobs/production-build/progress",await requireRunnerActorKey(input.ownerId),{recovery:"confirm-quiescent",scope,snapshotSha256:input.snapshotSha256,nonce},{signal:AbortSignal.timeout(4000)});
  return !!reply&&typeof reply==="object"&&isDeepStrictEqual(reply,{ok:true,scope,snapshotSha256:input.snapshotSha256,nonce,state:"verification-workers-quiescent"});
 }catch{return false;}
}
type RecoveryDependencies=Readonly<{confirmRunner?:typeof confirmRunnerQuiescent;fenceDatabase?:typeof fenceIndependentVerificationDatabase;observeMigrationHistory?:typeof observeFencedVerificationMigrationHistory}>;
/** Both lanes share the same ownership, checkpoint and metering fences. */
async function assertRecoveryExecution(tx:Prisma.TransactionClient,input:RecoveryInput,oldExecutionId:string,debug?:Readonly<{attemptId:string;sequence:number}>,idleRuntime?:Readonly<{id:string;startedAt:Date}>){
 need(UUID.test(oldExecutionId)&&(idleRuntime?oldExecutionId===input.executionId&&!debug:oldExecutionId!==input.executionId));
 const current=await tx.buildRun.findMany({where:{buildProjectId:input.projectId,operation:"ai_edit",status:"running"},select:{id:true,meta:true,errorCode:true},take:2});
 const old=await tx.buildRun.findUnique({where:{id:oldExecutionId}});
 const checkpoint=await tx.zoeBuildAgentCheckpoint.findUnique({where:{buildProjectId_userId_operationId:{buildProjectId:input.projectId,userId:input.ownerId,operationId:input.operationId}},select:{sourceVersion:true,phase:true,nextStep:true,contentSha256:true,commitOutcome:true}});

  const executionMatches=(value:Prisma.JsonValue|null)=>value&&typeof value==="object"&&!Array.isArray(value)&&value.kind==="zoe-agent-execution-v1"&&value.userId===input.ownerId&&value.operationId===input.operationId&&value.sourceVersion===input.sourceVersion;
  need((idleRuntime?current.length===0:current.length===1&&current[0]?.id===input.executionId&&current[0].errorCode===null&&executionMatches(current[0].meta))&&old?.buildProjectId===input.projectId&&old.operation==="ai_edit"&&["succeeded","failed","canceled"].includes(old.status)&&old.completedAt&&executionMatches(old.meta)&&checkpoint?.sourceVersion===input.sourceVersion&&checkpoint.phase==="working"&&checkpoint.contentSha256===input.checkpointSha256&&checkpoint.commitOutcome===null);

 if(idleRuntime){
  need(old.startedAt&&old.startedAt<=idleRuntime.startedAt&&old.completedAt>=idleRuntime.startedAt);
  need(await tx.buildRun.count({where:{buildProjectId:input.projectId,status:{in:["queued","running"]},id:{not:idleRuntime.id}}})===0);
 }
 need(Number.isSafeInteger(checkpoint.nextStep)&&checkpoint.nextStep>=0&&checkpoint.nextStep<ZOE_AGENT_MAX_NEXT_STEP);
 const taskKeys=[`${input.operationId}:edit`,`${input.operationId}:edit:step:${checkpoint.nextStep}`];
 const prefixes=[{idempotencyKey:{startsWith:`${input.operationId}:`}}];
 if(debug){
  need(Number.isSafeInteger(debug.sequence)&&debug.sequence>=0&&debug.sequence<192);
  const operation=`zb:edit:${input.projectId}:${debug.attemptId}`;
  prefixes.push({idempotencyKey:{startsWith:`${operation}:`}});
  taskKeys.push(`${operation}:edit`,...Array.from({length:debug.sequence+1},(_,ordinal)=>`${operation}:edit:step:${ordinal}`));
 }
 const freeKeys=taskKeys.map(key=>generationReservationKey(input.ownerId,key,"free_generation"));
 const held=await tx.aiCreditReservation.count({where:{userId:input.ownerId,status:"reserved",OR:[...prefixes,{idempotencyKey:{in:freeKeys}}]}});
 need(held===0);

}
async function readRecoveryAllocation(tx:Prisma.TransactionClient,input:RecoveryInput,attemptId:string,resourceId:string,admin:ReturnType<typeof configuredStandaloneDatabaseAdmin>,done:Date,requireExpired=true){
   const resource=await tx.buildResource.findUnique({where:{id:resourceId}}),c=resource?.config;
   need(resource?.buildProjectId===input.projectId&&resource.provider==="zoebuild-independent-postgres-v1"&&resource.type==="database"&&resource.status==="ready"&&c&&typeof c==="object"&&!Array.isArray(c)&&c.schemaVersion===1&&c.environment==="verification"&&c.ownerId===input.ownerId&&c.sourceVersion===input.sourceVersion&&c.attemptId===attemptId&&c.snapshotSha256===input.snapshotSha256&&c.clusterSystemId===admin.fence.applicationSystemId&&typeof c.allocationId==="string"&&/^[a-f0-9]{32}$/.test(c.allocationId)&&resource.providerRef===c.allocationId&&typeof c.database==="string"&&typeof c.expiresAtMs==="number"&&Number.isSafeInteger(c.expiresAtMs)&&c.expiresAtMs>0&&(!requireExpired||c.expiresAtMs<=done.getTime()));
 return {resource,config:c,projectId:input.projectId,database:c.database,allocationId:c.allocationId};
}
/** Unknown ordinary-runtime outcomes are never interpreted as success or as a
 * functional rejection. Only a fresh isolated attempt may verify this source.
 * Copied data uses the same binding and journal path, but only in the
 * expired, idle background lane after authenticating the retained archive. */
async function reconcileAbandonedOrdinaryRuntime(tx:Prisma.TransactionClient,input:RecoveryInput,bound:RecoveryBound,env:RecoveryEnv,generation:number,attemptId:string,row:Prisma.BuildRunGetPayload<Prisma.BuildRunDefaultArgs>,deps:RecoveryDependencies,idleOwner?:()=>Promise<void>){
 const m=row.meta,plan=runtimeVerificationPlan(bound.plan,bound.commerceRequired);
 need(row.id===`runtime:${attemptId}`&&row.buildProjectId===input.projectId&&row.sourceVersion===input.sourceVersion&&row.operation==="test"&&row.provider==="zoebuild-verification-runtime-v1"&&row.status==="running"&&row.errorCode===null&&row.completedAt===null&&row.startedAt&&Number.isFinite(row.startedAt.getTime())&&m&&typeof m==="object"&&!Array.isArray(m)&&typeof m.executionId==="string"&&typeof m.resourceId==="string"&&typeof m.bindingFingerprint==="string"&&SHA.test(m.bindingFingerprint));
 const identity={kind:row.provider,ownerId:input.ownerId,resourceId:m.resourceId,snapshotSha256:input.snapshotSha256,bindingFingerprint:m.bindingFingerprint,executionId:m.executionId,checkpointSha256:input.checkpointSha256,operationId:input.operationId,browserSha256:plan.browserSha256,apiSha256:plan.apiSha256,readbackSha256:plan.readbackSha256,...(plan.verificationMode?{verificationMode:plan.verificationMode}:{}),...(plan.commerceRequired?{commerceRequired:true}:{})};
 need(isDeepStrictEqual(m,identity));
 const idleRuntime=idleOwner?{id:row.id,startedAt:row.startedAt}:undefined;
 await assertRecoveryExecution(tx,input,m.executionId,undefined,idleRuntime);
 const admin=configuredStandaloneDatabaseAdmin(env),done=new Date();
 const allocation=await readRecoveryAllocation(tx,input,attemptId,m.resourceId,admin,done,false),c=allocation.config,resource=allocation.resource;
 need(!("syntheticBrowserDebug" in c)&&(idleOwner?"existingDataVerification" in c:!("existingDataVerification" in c))&&typeof c.migrationSecretRef==="string"&&c.migrationSecretRef.startsWith("zoebuild-secret:v1:")&&typeof resource.secretRef==="string"&&resource.secretRef.startsWith("zoebuild-secret:v1:")&&resource.secretRef!==c.migrationSecretRef&&typeof resource.providerRef==="string"&&typeof c.clusterSystemId==="string"&&typeof c.expiresAtMs==="number"&&row.startedAt.getTime()<=c.expiresAtMs);
 const secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
 need(typeof secret==="string"&&secret.length>=32);
 const copyServices=idleOwner?await import("./standaloneExistingDataVerification"):null;
 const copyPlan=copyServices?.parseExistingDataCopyPlan(c.existingDataVerification)??undefined;
 if(idleOwner){
  const clock=await tx.$queryRaw<Array<{now:Date}>>`SELECT clock_timestamp() AS now`;
  need(copyPlan&&c.expiresAtMs<=done.getTime()&&clock.length===1&&clock[0]?.now instanceof Date&&clock[0].now.getTime()>=c.expiresAtMs);
 }
 const migrationFingerprint=verificationMigrationBindingFingerprint({...input,attemptId},{id:m.resourceId,providerRef:resource.providerRef,secretRef:resource.secretRef,migrationSecretRef:c.migrationSecretRef,database:allocation.database,clusterSystemId:c.clusterSystemId,expiresAtMs:c.expiresAtMs},secret,copyPlan);
 const migration=await tx.buildRun.findUnique({where:{id:attemptId}}),mm=migration?.meta;
 need(migration?.status==="succeeded"&&migration.errorCode===null&&migration.buildProjectId===input.projectId&&migration.sourceVersion===input.sourceVersion&&migration.operation==="migrate"&&migration.provider==="zoebuild-verification-migration-v1"&&migration.completedAt&&Number.isFinite(migration.completedAt.getTime())&&migration.completedAt.getTime()<=row.startedAt.getTime()&&mm&&typeof mm==="object"&&!Array.isArray(mm)&&mm.kind===migration.provider&&mm.ownerId===input.ownerId&&mm.resourceId===m.resourceId&&mm.snapshotSha256===input.snapshotSha256&&mm.bindingFingerprint===migrationFingerprint&&parseExpectedMigrationHistory(mm.history)&&verificationRuntimeBindingFingerprint(migrationFingerprint,plan,secret)===m.bindingFingerprint);
 await verifyStandaloneDatabaseAdmission(tx,admin);
 const expired=c.expiresAtMs<=done.getTime();
 if(idleOwner){
  need(expired&&copyServices&&copyPlan&&isDeepStrictEqual(parseExpectedMigrationHistory(mm.history),copyPlan.target));
  const copyScope={ownerId:input.ownerId,projectId:input.projectId,sourceVersion:input.sourceVersion,attemptId,snapshotSha256:input.snapshotSha256};
  const copy=await copyServices.readExistingDataCopy(tx,copyScope,resource.id,allocation.allocationId,copyPlan,env);
  need(copy&&copy.evidence.clusterSystemId===admin.fence.applicationSystemId&&copy.evidence.sourceAllocationId!==allocation.allocationId);
  const authorize=async()=>{
   await idleOwner();
   await assertRecoveryExecution(tx,input,m.executionId as string,undefined,idleRuntime);
   return isDeepStrictEqual(await tx.buildRun.findUnique({where:{id:row.id}}),row)&&isDeepStrictEqual(await tx.buildRun.findUnique({where:{id:attemptId}}),migration)&&isDeepStrictEqual(await tx.buildResource.findUnique({where:{id:resource.id}}),resource)&&await readStandaloneDraftProject(tx,input,env);
  };
  need(await authorize());
  await (await import("./standaloneExistingDataRecoveryArchive")).verifyRecoveryArchive(copy.recovery,copy.recoveryArchive,authorize,AbortSignal.timeout(80_000));
  need(await (deps.confirmRunner??confirmRunnerQuiescent)(copyScope));
  await assertVerificationAllocationQuiescent(admin,allocation);
  need(await authorize());
  await (deps.fenceDatabase??fenceIndependentVerificationDatabase)(admin.connect,admin.fence,{projectId:input.projectId,allocationId:allocation.allocationId});
  await assertVerificationAllocationQuiescent(admin,allocation);
  need(await (deps.confirmRunner??confirmRunnerQuiescent)(copyScope)&&await authorize());
 }else if(expired)await assertVerificationAllocationQuiescent(admin,allocation);
 else{
  // The original execution is terminal and its runtime claim is already
  // consumed. A late redispatch cannot obtain another grant for that ID.
  // Confirm an idle dedicated Runner under its exclusive slot; then close
  // both previously issued roles in the independent cluster. No TTL edit.
  if(!await (deps.confirmRunner??confirmRunnerQuiescent)({...input,attemptId}))throw new StandaloneRuntimeRecoveryPending("RUNNER_RECOVERY_UNCONFIRMED");
  try{
   await assertVerificationAllocationQuiescent(admin,allocation);
   await (deps.fenceDatabase??fenceIndependentVerificationDatabase)(admin.connect,admin.fence,{projectId:input.projectId,allocationId:allocation.allocationId});
  }catch{throw new StandaloneRuntimeRecoveryPending("DATABASE_RECOVERY_FENCE_UNCONFIRMED");}
 }
 const updated=await tx.buildRun.updateMany({where:{id:row.id,buildProjectId:input.projectId,sourceVersion:input.sourceVersion,operation:"test",provider:row.provider,status:"running",errorCode:null,completedAt:null,meta:{equals:m as Prisma.InputJsonObject}},data:{status:"canceled",errorCode:expired?RECONCILED_EXPIRED_RUNTIME:RECONCILED_FENCED_RUNTIME,completedAt:new Date(),summary:expired?"Expired verification runtime reconciled; unknown outcome, not verified":"Quiescent verification runtime and database credentials fenced; unknown outcome, not verified",...(!expired?{meta:{...identity,recoveryFence:VERIFICATION_RECOVERY_FENCE}}:{})}});
 need(updated.count===1);
 need(await resolveStandaloneRecoveryGeneration(tx,input,bound,env)===generation+1);
}

/** Idle background recovery of one expired copied-data runtime. No session
 * continuation, AI dispatch, plan admission, source save or customer charge.
 * The worker holds the same distributed project ownership as a live edit. */
export async function reconcileExpiredCopiedRuntime(client:PrismaClient,runId:string,env:RecoveryEnv=process.env,deps:RecoveryDependencies={}):Promise<boolean>{
 if(!runId.startsWith("runtime:")||!UUID.test(runId.slice(8)))return false;
 const first=await client.buildRun.findUnique({where:{id:runId}}),m=first?.meta;
 if(!first||first.status!=="running"||first.operation!=="test"||first.provider!=="zoebuild-verification-runtime-v1"||typeof first.sourceVersion!=="number"||first.sourceVersion<1||!m||typeof m!=="object"||Array.isArray(m)||typeof m.ownerId!=="string"||typeof m.operationId!=="string"||typeof m.executionId!=="string"||!UUID.test(m.executionId)||typeof m.snapshotSha256!=="string"||!SHA.test(m.snapshotSha256)||typeof m.checkpointSha256!=="string"||!SHA.test(m.checkpointSha256))return false;
 const prefix=`zb:edit:${first.buildProjectId}:`;
 if(!m.operationId.startsWith(prefix)||!UUID.test(m.operationId.slice(prefix.length)))return false;
 const input:RecoveryInput={projectId:first.buildProjectId,ownerId:m.ownerId,sourceVersion:first.sourceVersion,operationId:m.operationId,executionId:m.executionId,snapshotSha256:m.snapshotSha256,checkpointSha256:m.checkpointSha256};
 const {acquireZoeGenerationOwnership}=await import("@zoeskoul/db/zoe-generation-ownership");
 const owner=await acquireZoeGenerationOwnership(input.projectId);if(!owner)return false;
 try{
  await owner.check();
  const {readOwnedZoeAgentCheckpoint}=await import("./zoeAgentCheckpointStore");
  const checkpoint=await readOwnedZoeAgentCheckpoint({client,userId:input.ownerId,buildProjectId:input.projectId,operationId:input.operationId});
  need(checkpoint?.sourceVersion===input.sourceVersion&&checkpoint.contentSha256===input.checkpointSha256&&(checkpoint.draft.funding==="paid"||checkpoint.draft.funding==="free_generation"));
  const {bindStandaloneDraftVerificationPlan}=await import("./standaloneDraftVerificationPlan");
  const bound=bindStandaloneDraftVerificationPlan(checkpoint.draft.state,input.snapshotSha256);need(bound);
  return await client.$transaction(async tx=>{
   const locked=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${input.projectId} AND c."ownerId"=${input.ownerId} AND b.status='draft' AND c."archivedAt" IS NULL AND c."currentVersion"=${input.sourceVersion} FOR UPDATE OF b FOR SHARE OF c`;
   need(locked.length===1&&await readStandaloneDraftProject(tx,input,env));
   const row=await tx.buildRun.findUnique({where:{id:runId}});need(row&&isDeepStrictEqual(row,first));
   const generation=await resolveStandaloneRecoveryGeneration(tx,input,bound,env);
   const attemptId=approvedStandaloneMigrationAttempt({...input,requested:true,resume:true,planAttemptSha256:bound.planAttemptSha256,recoveryGeneration:generation},env);
   need(attemptId&&runId===`runtime:${attemptId}`);
   await reconcileAbandonedOrdinaryRuntime(tx,input,bound,env,generation,attemptId,row,deps,()=>owner.check());
   await owner.check();return true;
  },{maxWait:5000,timeout:150_000});
 }finally{await owner.close();}
}

/** A consumed migration claim without a runtime is an unknown outcome.
 * Its journal predates the executionId field used by runtime journals. Bind
 * the claim to the unique terminal edit covering its original start time,
 * then reuse the existing owner/checkpoint/credit and physical fences. */
async function reconcileAbandonedOrdinaryMigration(tx:Prisma.TransactionClient,input:RecoveryInput,bound:RecoveryBound,env:RecoveryEnv,generation:number,attemptId:string,row:Prisma.BuildRunGetPayload<Prisma.BuildRunDefaultArgs>,deps:RecoveryDependencies){
 const m=row.meta,secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
 need(row.id===attemptId&&row.buildProjectId===input.projectId&&row.sourceVersion===input.sourceVersion&&row.operation==="migrate"&&row.provider==="zoebuild-verification-migration-v1"&&row.status==="running"&&row.errorCode===null&&row.completedAt===null&&row.startedAt&&Number.isFinite(row.startedAt.getTime())&&m&&typeof m==="object"&&!Array.isArray(m)&&typeof m.resourceId==="string"&&!("recovery" in m)&&typeof secret==="string"&&secret.length>=32);
 const prior=await tx.buildRun.findMany({where:{buildProjectId:input.projectId,operation:"ai_edit",status:{in:["succeeded","failed","canceled"]},startedAt:{lte:row.startedAt},completedAt:{gte:row.startedAt},AND:[{meta:{path:["kind"],equals:"zoe-agent-execution-v1"}},{meta:{path:["userId"],equals:input.ownerId}},{meta:{path:["operationId"],equals:input.operationId}},{meta:{path:["sourceVersion"],equals:input.sourceVersion}}]},select:{id:true,startedAt:true,completedAt:true},take:2});
 need(prior.length===1&&prior[0]?.startedAt&&prior[0]?.completedAt&&Number.isFinite(prior[0].startedAt.getTime())&&Number.isFinite(prior[0].completedAt.getTime())&&prior[0].startedAt<=row.startedAt&&prior[0].completedAt>=row.startedAt&&prior[0].completedAt.getTime()<=Date.now());
 const oldExecutionId=prior[0]!.id;
 await assertRecoveryExecution(tx,input,oldExecutionId);
 const admin=configuredStandaloneDatabaseAdmin(env);
 const allocation=await readRecoveryAllocation(tx,input,attemptId,m.resourceId,admin,new Date(),false);
 const binding=ordinaryMigrationRecoveryBinding({...input,attemptId},allocation.resource,m,secret);
 need(binding&&binding.clusterSystemId===admin.fence.applicationSystemId&&row.startedAt.getTime()<=binding.expiresAtMs);
 await verifyStandaloneDatabaseAdmission(tx,admin);
 if(!await (deps.confirmRunner??confirmRunnerQuiescent)({...input,attemptId}))throw new StandaloneRuntimeRecoveryPending("RUNNER_RECOVERY_UNCONFIRMED");
 let historyState:Awaited<ReturnType<typeof observeFencedVerificationMigrationHistory>>;
 try{
  await assertVerificationAllocationQuiescent(admin,allocation);
  // Always close both roles, even when the old allocation TTL has expired.
  // This is idempotent if a prior platform transaction failed after fencing.
  await (deps.fenceDatabase??fenceIndependentVerificationDatabase)(admin.connect,admin.fence,{projectId:input.projectId,allocationId:allocation.allocationId});
  historyState=await (deps.observeMigrationHistory??observeFencedVerificationMigrationHistory)(admin,{...allocation,history:binding.history});
 }catch{throw new StandaloneRuntimeRecoveryPending("DATABASE_RECOVERY_FENCE_UNCONFIRMED");}
 need(historyState==="absent"||historyState==="matching"||historyState==="other");
 await assertRecoveryExecution(tx,input,oldExecutionId);
 need(!await tx.buildRun.findUnique({where:{id:`runtime:${attemptId}`}}));
 const done=new Date(),recovery={operationId:input.operationId,checkpointSha256:input.checkpointSha256,executionId:oldExecutionId,historyState};
 const proof=migrationRecoveryProof({...recovery,attemptId,completedAtMs:done.getTime(),bindingFingerprint:binding.original.bindingFingerprint,history:binding.history},secret);
 const updated=await tx.buildRun.updateMany({where:{id:attemptId,buildProjectId:input.projectId,sourceVersion:input.sourceVersion,operation:"migrate",provider:row.provider,status:"running",errorCode:null,completedAt:null,startedAt:row.startedAt,meta:{equals:m as Prisma.InputJsonObject}},data:{status:"canceled",errorCode:RECONCILED_FENCED_MIGRATION,completedAt:done,summary:"Interrupted isolated migration fenced; history observed, not verified",meta:{...binding.original,recovery:{...recovery,proof}}}});
 need(updated.count===1);
 need(await resolveStandaloneRecoveryGeneration(tx,input,bound,env)===generation+1);
}
/** Resume-only recovery for prepared verification (migration, ordinary runtime or synthetic). The caller holds a NEW authenticated edit execution
 * and the exact decrypted, dependency-sealed checkpoint. Old credentials are
 * fenced by expiry or confirmed Runner quiescence and role revocation; both independent role
 * session sets must be empty. The existing selector validates the paired
 * canceled journals before the transaction commits. No command replay, application schema changes,
 * model call, verification receipt or source promotion is performed here. */
export async function reconcileExpiredSyntheticBrowserDebug(client:PrismaClient,input:Omit<VerificationDatabaseScope,"attemptId"> & Readonly<{operationId:string;executionId:string;checkpointSha256:string}>,bound:Readonly<{snapshotSha256:string;plan:StandaloneDraftVerificationPlan;planAttemptSha256?:string;commerceRequired?:true}>,env:Readonly<Record<string,string|undefined>>=process.env,deps:RecoveryDependencies={}):Promise<StandaloneBrowserRepairEvidence|null>{
 need(input.snapshotSha256===bound.snapshotSha256&&UUID.test(input.executionId)&&SHA.test(input.checkpointSha256)&&input.operationId.startsWith(`zb:edit:${input.projectId}:`));
 return client.$transaction(async tx=>{
  // Serialize with the ordinary execution claim and keep the saved revision
  // fenced while checking the exact pair. No application records are read.
  const locked=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${input.projectId} AND c."ownerId"=${input.ownerId} AND b.status='draft' AND c."archivedAt" IS NULL AND c."currentVersion"=${input.sourceVersion} FOR UPDATE OF b FOR SHARE OF c`;
  need(locked.length===1&&await readStandaloneDraftProject(tx,input,env));
  const generation=await resolveStandaloneRecoveryGeneration(tx,input,bound,env);
  const attempt=(g:number)=>approvedStandaloneMigrationAttempt({...input,requested:true,resume:true,planAttemptSha256:bound.planAttemptSha256,recoveryGeneration:g},env);
  const parentId=attempt(generation);need(parentId);
  const parent=await tx.buildRun.findUnique({where:{id:`runtime:${parentId}`}});
  if(parent?.status==="running"){
   await reconcileAbandonedOrdinaryRuntime(tx,input,bound,env,generation,parentId,parent,deps);
   // The existing resume path consumes the new canonical attempt identity and
   // verifies the same prepared source, without another model proposal.
   return null;
  }

  if(!parent){
   const migration=await tx.buildRun.findUnique({where:{id:parentId}});
   if(migration?.status==="running"){
    await reconcileAbandonedOrdinaryMigration(tx,input,bound,env,generation,parentId,migration,deps);
    return null;
   }
  }

  // If the transaction committed but checkpoint reopening was interrupted, use
  // the immediately preceding fully reconciled rejection, not a new runtime.
  const previous=!parent&&generation>0?attempt(generation-1):null;
  const originalId=previous??parentId;
  const original=previous?await tx.buildRun.findUnique({where:{id:`runtime:${originalId}`}}):parent;
  if(original?.status!=="failed")return null;
  const childId=syntheticBrowserDebugAttemptId(originalId);
  const [child,runtime]=await Promise.all([tx.buildRun.findUnique({where:{id:`debug:${childId}`}}),tx.buildRun.findUnique({where:{id:`runtime:${childId}`}})]);
  if(!child||child.status==="succeeded")return null;
  if(!previous&&child.status==="running"&&runtime?.status==="canceled"&&child.meta&&typeof child.meta==="object"&&!Array.isArray(child.meta)&&child.meta.phase==="selected"&&child.meta.operation==="close"&&runtime.errorCode===null)return null; // existing confirmed-close recovery owns this case
  const d=child.meta,m=original.meta,r=runtime?.meta;
  need(d&&typeof d==="object"&&!Array.isArray(d)&&m&&typeof m==="object"&&!Array.isArray(m)&&r&&typeof r==="object"&&!Array.isArray(r));
  need(d.checkpointSha256===input.checkpointSha256&&m.checkpointSha256===input.checkpointSha256&&r.checkpointSha256===input.checkpointSha256&&d.operationId===input.operationId&&d.ownerId===input.ownerId&&d.snapshotSha256===input.snapshotSha256&&d.parentAttemptId===originalId&&typeof d.executionId==="string"&&UUID.test(d.executionId)&&d.executionId!==input.executionId&&isRecoverableSyntheticSelection(d,!!previous));
  const rejected=parseRuntimeBrowserRejection(m.rejection);
  need(rejected&&rejected.browserSha256===bound.plan.browserSha256&&rejected.failedStep<bound.plan.browserChecks.length);
  const evidence={attemptId:originalId,snapshotSha256:input.snapshotSha256,artifactSha256:rejected.artifactSha256,browserSha256:rejected.browserSha256,failedStep:rejected.failedStep,checks:bound.plan.browserChecks,...(rejected.observation?{observation:rejected.observation}:{})};
  need(typeof d.sequence==="number");
  await assertRecoveryExecution(tx,input,d.executionId,{attemptId:childId,sequence:d.sequence});
  if(previous){need(child.status==="canceled"&&child.errorCode===RECONCILED_SYNTHETIC_DEBUG&&runtime?.status==="canceled"&&runtime.errorCode===RECONCILED_SYNTHETIC_DEBUG);return evidence;}
  need(child.status==="running"&&child.errorCode===null&&child.completedAt===null&&runtime?.status==="running"&&runtime.errorCode===null&&runtime.completedAt===null&&typeof m.resourceId==="string"&&typeof r.resourceId==="string"&&m.resourceId!==r.resourceId);
  const admin=configuredStandaloneDatabaseAdmin(env),done=new Date();
  const allocations=[await readRecoveryAllocation(tx,input,originalId,m.resourceId,admin,done),await readRecoveryAllocation(tx,input,childId,r.resourceId,admin,done)];
  await verifyStandaloneDatabaseAdmission(tx,admin);
  for(const allocation of allocations)await assertVerificationAllocationQuiescent(admin,allocation);
  // Retain the original selection, including the command hash, and record
  // only the unknown terminal outcome. All writes are a single CAS transaction.
  const nextMeta={...d,...(d.phase==="selected"?{reconciledOutcome:"unknown"}:{})} as Prisma.InputJsonObject;
  const cancel={status:"canceled" as const,errorCode:RECONCILED_SYNTHETIC_DEBUG,completedAt:done};
  for(const row of [child,runtime]){
   const updated=await tx.buildRun.updateMany({where:{id:row.id,buildProjectId:input.projectId,sourceVersion:input.sourceVersion,operation:"test",provider:row.provider,status:"running",errorCode:null,completedAt:null,meta:{equals:row.meta as Prisma.InputJsonObject}},data:{...cancel,summary:"Expired synthetic browser attempt reconciled; unknown outcome, not verified",...(row.id===child.id?{meta:nextMeta}:{})}});
   need(updated.count===1);
  }
  // This reuses the canonical owner/task/source/plan/migration/resource proof
  // including both expiries and binding fingerprints. Any mismatch rolls back.
  need(await resolveStandaloneRecoveryGeneration(tx,input,bound,env)===generation+1);
  return evidence;
 },{isolationLevel:"Serializable",timeout:30_000});
}
