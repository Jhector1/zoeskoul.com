import {STANDALONE_RENDER_SMOKE_MODE,STANDALONE_RENDER_SMOKE_SHA256,isStandaloneRenderSmokeEvidence,standaloneRenderSmokeEvidence,type StandaloneRenderSmokeEvidence} from "@zoeskoul/build-executor-contracts";
import {parseBrowserFailureObservation,type BrowserFailureObservation} from "@zoeskoul/build-executor-contracts";
import "server-only";
import {createStandaloneRenderSmokePlan,parseStandaloneDraftVerificationPlan,type StandaloneDraftVerificationPlan,type StandaloneReadbackCheck} from "./standaloneDraftVerificationPlan";
import {deriveAppDatabaseNames,type PrismaClient,type AdminSession} from "@zoeskoul/db";
import type {StandaloneDatabaseAdminConfiguration} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import type {MigrationRunScope} from "./standaloneVerificationMigrationJournal";
const PROVIDER="zoebuild-verification-runtime-v1";
const SHA=/^[a-f0-9]{64}$/;
const need=(ok:unknown)=>{if(!ok)throw Error("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");};
type Client=Pick<PrismaClient,"buildRun">;
export type RuntimeVerificationPlan=Readonly<{browserSha256:string;browserSteps:number;apiSha256:string|null;readbackSha256:string;checks:readonly StandaloneReadbackCheck[];commerceRequired?:true;verificationMode?:typeof STANDALONE_RENDER_SMOKE_MODE}>;
/** Re-derive the plan from the authenticated draft. No environment plan or
 * caller-supplied success receipt can authorize the runtime. */
export function runtimeVerificationPlan(plan:StandaloneDraftVerificationPlan,commerceRequired?:true):RuntimeVerificationPlan {
 if(plan.format===2){
  const expected=createStandaloneRenderSmokePlan();
  need(Object.keys(plan).sort().join(",")===Object.keys(expected).sort().join(",")&&Object.entries(expected).every(([key,value])=>JSON.stringify((plan as Record<string,unknown>)[key])===JSON.stringify(value)));
  return Object.freeze({verificationMode:STANDALONE_RENDER_SMOKE_MODE,browserSha256:expected.browserSha256,browserSteps:0,apiSha256:null,readbackSha256:expected.readbackSha256,checks:expected.readbackChecks,...(commerceRequired?{commerceRequired:true as const}:{})});
 }
 const parsed=parseStandaloneDraftVerificationPlan({browserChecks:plan.browserChecks,readbackChecks:plan.readbackChecks});
 if(plan.format!==1||plan.apiSha256!==null||plan.browserSha256!==parsed.browserSha256||plan.readbackSha256!==parsed.readbackSha256)throw Error("APP_DATABASE_RUNTIME_PLAN_DENIED");
 return Object.freeze({browserSha256:parsed.browserSha256,browserSteps:parsed.browserChecks.length,apiSha256:null,readbackSha256:parsed.readbackSha256,checks:parsed.readbackChecks,...(commerceRequired?{commerceRequired:true as const}:{})});
}
type Plan=RuntimeVerificationPlan;
/** Common independent-cluster and zero-live-role-session proof. No DDL,
 * credential disclosure, forced disconnection or source mutation. */
async function assertVerificationSessionQuiescent(session:AdminSession,admin:StandaloneDatabaseAdminConfiguration,database:string,names:ReturnType<typeof deriveAppDatabaseNames>){
 const {rows}=await session.query("SELECT current_database() AS db, system_identifier::text AS sid, NOT pg_is_in_recovery() AS writable, current_user=session_user AS direct, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin FROM pg_control_system()");
  need(rows.length===1&&rows[0]?.db===database&&rows[0]?.sid===admin.fence.applicationSystemId&&rows[0]?.writable===true&&rows[0]?.direct===true&&rows[0]?.admin===true);
  const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=$1 AND usename=ANY($2::text[])",[database,[names.migrationRole,names.runtimeRole]]);
  need(active.rows.length===1&&active.rows[0]?.active==="0");
}
export async function assertVerificationAllocationQuiescent(admin:StandaloneDatabaseAdminConfiguration,scope:Readonly<{projectId:string;database:string;allocationId:string}>){
 const names=deriveAppDatabaseNames(scope.projectId,"verification",scope.allocationId);
 need(names.database===scope.database&&admin.fence.applicationSystemId!==admin.fence.platformSystemId);
 await admin.connect(scope.database,session=>assertVerificationSessionQuiescent(session,admin,scope.database,names));
}

export type RuntimeRunScope=MigrationRunScope & (Readonly<{executionId:string;checkpointSha256:string;operationId:string;publicationBindingSha256?:never}>|Readonly<{publicationBindingSha256:string;operationId:string;executionId?:never;checkpointSha256?:never}>);
function identity(scope:RuntimeRunScope,plan:Plan){return {kind:PROVIDER,ownerId:scope.ownerId,resourceId:scope.resourceId,snapshotSha256:scope.snapshotSha256,bindingFingerprint:scope.bindingFingerprint,...(scope.publicationBindingSha256===undefined?{executionId:scope.executionId,checkpointSha256:scope.checkpointSha256}:{publicationBindingSha256:scope.publicationBindingSha256}),operationId:scope.operationId,browserSha256:plan.browserSha256,apiSha256:plan.apiSha256,readbackSha256:plan.readbackSha256,...(plan.verificationMode?{verificationMode:plan.verificationMode}:{}),...(plan.commerceRequired?{commerceRequired:true as const}:{})};}
function where(scope:RuntimeRunScope,status:"running"|"succeeded"){return {id:`runtime:${scope.attemptId}`,buildProjectId:scope.projectId,operation:"test" as const,provider:PROVIDER,sourceVersion:scope.sourceVersion,status};}
export async function claimVerificationRuntime(client:Client,scope:RuntimeRunScope,plan:Plan){
 // Unique ID consumes the attempt before the vault can be opened. Never retry mutations.
 await client.buildRun.create({data:{...where(scope,"running"),meta:identity(scope,plan),startedAt:new Date(),summary:"Isolated application runtime verification"},select:{id:true}});
}
export async function verificationRuntimeRunning(client:Client,scope:RuntimeRunScope,plan:Plan){
 const row=await client.buildRun.findFirst({where:{...where(scope,"running"),meta:{equals:identity(scope,plan)}},select:{id:true}});
 return !!row;
}
export type RuntimeEvidence=Readonly<{artifactSha256:string;browserSha256:string;browserSteps:number;apiSha256:string|null;apiSteps:number;commerceReadVerified?:true}> & Partial<StandaloneRenderSmokeEvidence>;
export function parseRuntimeEvidence(value:unknown):RuntimeEvidence|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(v.verificationMode===STANDALONE_RENDER_SMOKE_MODE){
  const expectedKeys=["apiSha256","apiSteps","artifactSha256","browserSha256","browserSteps","browserSmoke","databaseConnectivity","runtimeSmoke","verificationMode",...(v.commerceReadVerified===true?["commerceReadVerified"]:[])].sort().join(",");
  if(Object.keys(v).sort().join(",")!==expectedKeys||!isStandaloneRenderSmokeEvidence(v)||typeof v.artifactSha256!=="string"||!SHA.test(v.artifactSha256)||v.browserSha256!==STANDALONE_RENDER_SMOKE_SHA256||v.browserSteps!==0||v.apiSha256!==null||v.apiSteps!==0)return null;
  return {artifactSha256:v.artifactSha256,browserSha256:STANDALONE_RENDER_SMOKE_SHA256,browserSteps:0,apiSha256:null,apiSteps:0,...standaloneRenderSmokeEvidence(),...(v.commerceReadVerified===true?{commerceReadVerified:true as const}:{})};
 }
 if(v.browserSha256===STANDALONE_RENDER_SMOKE_SHA256)return null;
 if((Object.keys(v).sort().join(",")!=="apiSha256,apiSteps,artifactSha256,browserSha256,browserSteps"&&!(v.commerceReadVerified===true&&Object.keys(v).sort().join(",")==="apiSha256,apiSteps,artifactSha256,browserSha256,browserSteps,commerceReadVerified"))||typeof v.artifactSha256!=="string"||!SHA.test(v.artifactSha256)||typeof v.browserSha256!=="string"||!SHA.test(v.browserSha256)||(v.apiSha256!==null&&(typeof v.apiSha256!=="string"||!SHA.test(v.apiSha256)))||typeof v.browserSteps!=="number"||!Number.isSafeInteger(v.browserSteps)||v.browserSteps<1||v.browserSteps>16||typeof v.apiSteps!=="number"||!Number.isSafeInteger(v.apiSteps)||(v.apiSha256===null?v.apiSteps!==0:v.apiSteps<1||v.apiSteps>8))return null;
 return {artifactSha256:v.artifactSha256,browserSha256:v.browserSha256,browserSteps:v.browserSteps,apiSha256:v.apiSha256,apiSteps:v.apiSteps,...(v.commerceReadVerified===true?{commerceReadVerified:true as const}:{})};
}
export function runtimeEvidenceMatchesPlan(evidence:RuntimeEvidence,plan:RuntimeVerificationPlan):boolean {
 return !!parseRuntimeEvidence(evidence)&&evidence.verificationMode===plan.verificationMode&&evidence.browserSha256===plan.browserSha256&&evidence.browserSteps===plan.browserSteps&&evidence.apiSha256===plan.apiSha256&&evidence.commerceReadVerified===plan.commerceRequired;
}
/** Trusted fixed readback, not candidate SQL. Only ordinary public tables and
 * built-in scalar columns; run under the restricted runtime role, read-only. */
export async function completeVerificationRuntime(client:Client,scope:RuntimeRunScope,plan:Plan,evidence:RuntimeEvidence,admin:StandaloneDatabaseAdminConfiguration,database:string,allocationId:string,authorize:()=>Promise<boolean>){
 need(runtimeEvidenceMatchesPlan(evidence,plan)&&await verificationRuntimeRunning(client,scope,plan)&&await authorize());
 const names=deriveAppDatabaseNames(scope.projectId,"verification",allocationId);
 need(names.database===database&&admin.fence.applicationSystemId!==admin.fence.platformSystemId);
 await admin.connect(database,async session=>{
  await assertVerificationSessionQuiescent(session,admin,database,names);
  await session.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try{
   await session.query("SET LOCAL search_path=pg_catalog");await session.query("SET LOCAL statement_timeout='5s'");await session.query("SET LOCAL lock_timeout='2s'");
   await session.query(`SET LOCAL ROLE "${names.runtimeRole}"`);
   if(plan.verificationMode===STANDALONE_RENDER_SMOKE_MODE){
    // Genuine independent database identity/role probe, not business-row evidence.
    const probe=await session.query("SELECT 1::pg_catalog.text AS value,current_user::pg_catalog.text AS role,current_database() AS db");
    need(probe.rows.length===1&&probe.rows[0]?.value==="1"&&probe.rows[0]?.role===names.runtimeRole&&probe.rows[0]?.db===database);
   }
   for(const c of plan.checks){
    // Quote only validated identifiers. Verify ordinary base relation and
    // builtin types before casting values to text (no user-defined casts).
    const columns=await session.query("SELECT a.attname AS name FROM pg_catalog.pg_class r JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid JOIN pg_catalog.pg_type t ON t.oid=a.atttypid JOIN pg_catalog.pg_namespace tn ON tn.oid=t.typnamespace WHERE n.nspname='public' AND r.relname=$1 AND r.relkind='r' AND NOT r.relispartition AND a.attnum>0 AND NOT a.attisdropped AND a.attname=ANY($2::text[]) AND tn.nspname='pg_catalog' AND t.typname IN ('text','varchar','int2','int4','int8','bool')",[c.table,[c.keyColumn,c.valueColumn]]);
    need(columns.rows.length===2&&columns.rows.some(x=>x.name===c.keyColumn)&&columns.rows.some(x=>x.name===c.valueColumn));
    const result=await session.query(`SELECT "${c.valueColumn}"::pg_catalog.text AS value FROM ONLY public."${c.table}" WHERE "${c.keyColumn}"::pg_catalog.text=$1 LIMIT 2`,[c.keyValue]);
    need(result.rows.length===1&&result.rows[0]?.value===c.value);
   }
  }finally{await session.query("ROLLBACK");}
 });
 need(await authorize());
 const result=await client.buildRun.updateMany({where:{...where(scope,"running"),meta:{equals:identity(scope,plan)}},data:{status:"succeeded",completedAt:new Date(),summary:plan.verificationMode?"Isolated runtime, rendering and database connectivity verified; business checks skipped":"Isolated runtime and database readback verified",meta:{...identity(scope,plan),evidence,readbackCount:plan.checks.length}}});
 need(result.count===1);
 return {readbackSha256:plan.readbackSha256,checksPassed:plan.checks.length,...(plan.verificationMode?{state:"skipped" as const}:{})};
}

export type RuntimeBrowserRejection=Readonly<{artifactSha256:string;browserSha256:string;failedStep:number;observation?:BrowserFailureObservation}>;
export function parseRuntimeBrowserRejection(value:unknown):RuntimeBrowserRejection|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 const fields=Object.keys(v).sort().join(",");
 if((fields!=="artifactSha256,browserSha256,failedStep"&&fields!=="artifactSha256,browserSha256,failedStep,observation")||typeof v.artifactSha256!=="string"||!SHA.test(v.artifactSha256)||typeof v.browserSha256!=="string"||!SHA.test(v.browserSha256)||typeof v.failedStep!=="number"||!Number.isSafeInteger(v.failedStep)||v.failedStep<0||v.failedStep>=16)return null;
 const observation=parseBrowserFailureObservation(v.observation);
 if(fields.endsWith(",observation")&&!observation)return null;
 return {artifactSha256:v.artifactSha256,browserSha256:v.browserSha256,failedStep:v.failedStep,...(observation?{observation}:{})};
}
/** Record only an explicit browser assertion rejection after strict Runner
 * cleanup. Unknown failures remain running for reconciliation; no readback or
 * success evidence can be inferred from a failed assertion. */
export async function rejectVerificationRuntime(client:Client,scope:RuntimeRunScope,plan:Plan,rejection:RuntimeBrowserRejection,admin:StandaloneDatabaseAdminConfiguration,database:string,allocationId:string,authorize:()=>Promise<boolean>){
 need(!!parseRuntimeBrowserRejection(rejection)&&rejection.browserSha256===plan.browserSha256&&rejection.failedStep<plan.browserSteps&&await verificationRuntimeRunning(client,scope,plan)&&await authorize());
 const names=deriveAppDatabaseNames(scope.projectId,"verification",allocationId);
 need(names.database===database&&admin.fence.applicationSystemId!==admin.fence.platformSystemId);
 await admin.connect(database,async session=>{
  await assertVerificationSessionQuiescent(session,admin,database,names);
 });
 need(await authorize());
 const result=await client.buildRun.updateMany({where:{...where(scope,"running"),meta:{equals:identity(scope,plan)}},data:{status:"failed",completedAt:new Date(),summary:"Isolated browser assertion rejected",meta:{...identity(scope,plan),rejection}}});
 need(result.count===1);
}

export const CLOSED_RUNTIME_RELAY_FAILURE="APP_DATABASE_VERIFICATION_RELAY_FAILURE_CLOSED";
export type RuntimeRelayFailure=Readonly<{artifactSha256:string;browserSha256:string;code:"BROWSER_RELAY_FAILURE"}>;
export function parseRuntimeRelayFailure(value:unknown):RuntimeRelayFailure|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="artifactSha256,browserSha256,code"||typeof v.artifactSha256!=="string"||!SHA.test(v.artifactSha256)||typeof v.browserSha256!=="string"||!SHA.test(v.browserSha256)||v.code!=="BROWSER_RELAY_FAILURE")return null;
 return {artifactSha256:v.artifactSha256,browserSha256:v.browserSha256,code:v.code};
}
/** Shared strict close fence; neither outcome is a functional rejection or verification pass. */
async function closeCleanRuntime(client:Client,scope:RuntimeRunScope,plan:Plan,admin:StandaloneDatabaseAdminConfiguration,database:string,allocationId:string,authorize:()=>Promise<boolean>,failure?:RuntimeRelayFailure){
 need(await verificationRuntimeRunning(client,scope,plan)&&await authorize());
 const names=deriveAppDatabaseNames(scope.projectId,"verification",allocationId);
 need(names.database===database&&admin.fence.applicationSystemId!==admin.fence.platformSystemId);
 await admin.connect(database,async session=>{
  await assertVerificationSessionQuiescent(session,admin,database,names);
 });
 need(await authorize());
 const result=await client.buildRun.updateMany({where:{...where(scope,"running"),meta:{equals:identity(scope,plan)}},data:{status:"canceled",completedAt:new Date(),...(failure?{errorCode:CLOSED_RUNTIME_RELAY_FAILURE,summary:"Browser relay failed; strict runtime cleanup confirmed; no verification receipt",meta:{...identity(scope,plan),relayFailure:failure}}:{summary:"Synthetic browser runtime closed; no verification receipt"})}});
 need(result.count===1);
}

export async function closeSyntheticBrowserDebugRuntime(client:Client,scope:RuntimeRunScope,plan:Plan,admin:StandaloneDatabaseAdminConfiguration,database:string,allocationId:string,authorize:()=>Promise<boolean>){
 return closeCleanRuntime(client,scope,plan,admin,database,allocationId,authorize);
}
export async function closeVerificationRelayFailure(client:Client,scope:RuntimeRunScope,plan:Plan,failure:RuntimeRelayFailure,admin:StandaloneDatabaseAdminConfiguration,database:string,allocationId:string,authorize:()=>Promise<boolean>){
 need(!!parseRuntimeRelayFailure(failure)&&failure.browserSha256===plan.browserSha256);
 return closeCleanRuntime(client,scope,plan,admin,database,allocationId,authorize,failure);
}
