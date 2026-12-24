import "server-only";
import {createHmac} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import { deriveAppDatabaseNames, reconcileIndependentRuntimePrivileges, observeProductionRuntimeFence, reopenProductionRuntime, verifyOpenProductionRuntime, type PrismaClient, type Prisma, type AdminSession } from "@zoeskoul/db";
import type { StandaloneDatabaseAdminConfiguration, VerificationDatabaseScope } from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";

const PROVIDER="zoebuild-verification-migration-v1";
const SHA=/^[a-f0-9]{64}$/;
const NAME=/^[A-Za-z0-9_-]{1,255}$/;
export type ExpectedMigration=Readonly<{name:string;checksum:string}>;
export type MigrationRunScope=VerificationDatabaseScope & Readonly<{resourceId:string;bindingFingerprint:string}>;
/** Canonical resource binding shared by credential authority and verified save. */
export function verificationMigrationBindingFingerprint(scope:VerificationDatabaseScope,resource:Readonly<{id:string;providerRef:string;secretRef:string;migrationSecretRef:string;database:string;clusterSystemId:string;expiresAtMs:number}>,secret:string,copyPlan?:Readonly<{baseline:readonly ExpectedMigration[];target:readonly ExpectedMigration[]}>,publicationBindingSha256?:string){
 // An allocation requiring copied records must never be reinterpreted as an
 // empty verification database, including during an authority poll.
 return createHmac("sha256",secret).update(JSON.stringify([PROVIDER,scope.ownerId,scope.projectId,scope.sourceVersion,scope.attemptId,scope.snapshotSha256,resource.id,resource.providerRef,resource.secretRef,resource.migrationSecretRef,resource.database,resource.clusterSystemId,resource.expiresAtMs,...(copyPlan?["existing-data-copy-v1",copyPlan.baseline,copyPlan.target]:[]),...(publicationBindingSha256?["publication-verification-v1",publicationBindingSha256]:[])])).digest("hex");
}
export function verificationRuntimeBindingFingerprint(migrationFingerprint:string,plan:Readonly<{browserSha256:string;apiSha256:string|null;readbackSha256:string;commerceRequired?:true;verificationMode?:"render-smoke-v1"}>|null,secret:string){
 return createHmac("sha256",secret).update(JSON.stringify(["zoebuild-verification-runtime-v1",migrationFingerprint,plan?.browserSha256,plan?.apiSha256,plan?.readbackSha256,...(plan?.verificationMode?[plan.verificationMode]:[]),...(plan?.commerceRequired?["commerce-read-required"]:[])])).digest("hex");
}
type Client=Pick<PrismaClient,"buildRun">;
const need=(ok:unknown)=>{if(!ok)throw Error("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");};
export function parseExpectedMigrationHistory(value:unknown):ExpectedMigration[]|null {
 if(!Array.isArray(value)||!value.length)return null;
 const seen=new Set<string>(),history:ExpectedMigration[]=[];
 for(const row of value){
  if(!row||typeof row!=="object"||Array.isArray(row)||Object.keys(row).length!==2||typeof row.name!=="string"||!NAME.test(row.name)||typeof row.checksum!=="string"||!SHA.test(row.checksum)||seen.has(row.name))return null;
  seen.add(row.name);history.push({name:row.name,checksum:row.checksum});
 }
 return history.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
}
function identity(scope:MigrationRunScope){return {kind:PROVIDER,ownerId:scope.ownerId,resourceId:scope.resourceId,snapshotSha256:scope.snapshotSha256,bindingFingerprint:scope.bindingFingerprint};}
function where(scope:MigrationRunScope,status:"queued"|"running"|"succeeded"){
 return {id:scope.attemptId,buildProjectId:scope.projectId,operation:"migrate" as const,provider:PROVIDER,sourceVersion:scope.sourceVersion,status};
}
/** A durable unique BuildRun insert precedes any migration dispatch. Never
 * reuse an attempt after an ambiguous transport or credential handoff. */
export async function admitVerificationMigration(client:Client,scope:MigrationRunScope,historyInput:unknown){
 const history=parseExpectedMigrationHistory(historyInput);if(!history)throw Error("APP_DATABASE_MIGRATION_HISTORY_INVALID");
 await client.buildRun.create({data:{...where(scope,"queued"),meta:{...identity(scope),history},summary:"Isolated verification migration"},select:{id:true}});
}
export async function readVerificationMigrationRun(client:Client,scope:MigrationRunScope,status:"queued"|"running"|"succeeded"){
 const row=await client.buildRun.findFirst({where:where(scope,status),select:{meta:true}});
 const meta=row?.meta;if(!meta||typeof meta!=="object"||Array.isArray(meta))return null;
 const expected=identity(scope);
 if(meta.kind!==expected.kind||meta.ownerId!==expected.ownerId||meta.resourceId!==expected.resourceId||meta.snapshotSha256!==expected.snapshotSha256||meta.bindingFingerprint!==expected.bindingFingerprint)return null;
 const history=parseExpectedMigrationHistory(meta.history);return history?{history}:null;
}
/** CAS across Runner/authority processes, before opening the encrypted vault.
 * A lost response intentionally consumes the claim; no automatic DDL retry. */
export async function claimVerificationMigration(client:Client,scope:MigrationRunScope){
 const run=await readVerificationMigrationRun(client,scope,"queued");if(!run)throw Error("APP_DATABASE_MIGRATION_CLAIM_DENIED");
 const result=await client.buildRun.updateMany({where:{...where(scope,"queued"),meta:{equals:{...identity(scope),history:run.history}}},data:{status:"running",startedAt:new Date()}});
 need(result.count===1);
}
export function matchesMigrationHistory(expected:readonly ExpectedMigration[],rows:readonly Record<string,unknown>[]):boolean {
 if(rows.length!==expected.length)return false;
 const seen=new Set<string>(),byName=new Map(expected.map(x=>[x.name,x.checksum]));
 for(const row of rows){if(typeof row.name!=="string"||seen.has(row.name)||!byName.has(row.name)||byName.get(row.name)!==row.checksum||row.finished!==true||row.rolledBack!==false)return false;seen.add(row.name);}
 return true;
}
export async function readStandaloneMigrationHistoryRows(session:AdminSession){
 return (await session.query('SELECT migration_name::text AS name, checksum::text AS checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack" FROM public._prisma_migrations')).rows;
}
async function verifyMigrationHistory(session:AdminSession,history:readonly ExpectedMigration[]){
 need(matchesMigrationHistory(history,await readStandaloneMigrationHistoryRows(session)));
}
/** A discarded private verification allocation is never evidence of success.
 * Reuse the original migration binding; no new credential or TTL is issued. */
export const RECONCILED_FENCED_MIGRATION="APP_DATABASE_VERIFICATION_FENCED_MIGRATION_RECONCILED";
export type AbandonedMigrationHistory="absent"|"matching"|"other";
export function ordinaryMigrationRecoveryBinding(scope:VerificationDatabaseScope,resource:Prisma.BuildResourceGetPayload<Prisma.BuildResourceDefaultArgs>|null,meta:Prisma.JsonValue,secret:string|undefined){
 if(!resource||resource.buildProjectId!==scope.projectId||resource.provider!=="zoebuild-independent-postgres-v1"||resource.type!=="database"||resource.status!=="ready"||!meta||typeof meta!=="object"||Array.isArray(meta)||typeof secret!=="string"||secret.length<32)return null;
 const c=resource.config;
 if(!c||typeof c!=="object"||Array.isArray(c)||c.schemaVersion!==1||c.ownerId!==scope.ownerId||c.environment!=="verification"||c.sourceVersion!==scope.sourceVersion||c.attemptId!==scope.attemptId||c.snapshotSha256!==scope.snapshotSha256||"syntheticBrowserDebug" in c||"existingDataVerification" in c||typeof resource.providerRef!=="string"||!/^[a-f0-9]{32}$/.test(resource.providerRef)||c.allocationId!==resource.providerRef||typeof c.clusterSystemId!=="string"||!/^[0-9]{1,20}$/.test(c.clusterSystemId)||typeof c.database!=="string"||c.database!==deriveAppDatabaseNames(scope.projectId,"verification",resource.providerRef).database||typeof c.expiresAtMs!=="number"||!Number.isSafeInteger(c.expiresAtMs)||c.expiresAtMs<=0||typeof resource.secretRef!=="string"||!resource.secretRef.startsWith("zoebuild-secret:v1:")||typeof c.migrationSecretRef!=="string"||!c.migrationSecretRef.startsWith("zoebuild-secret:v1:")||resource.secretRef===c.migrationSecretRef)return null;
 const bindingFingerprint=verificationMigrationBindingFingerprint(scope,{id:resource.id,providerRef:resource.providerRef,secretRef:resource.secretRef,migrationSecretRef:c.migrationSecretRef,database:c.database,clusterSystemId:c.clusterSystemId,expiresAtMs:c.expiresAtMs},secret);
 const history=parseExpectedMigrationHistory(meta.history);
 if(!history)return null;
 const original={...identity({...scope,resourceId:resource.id,bindingFingerprint}),history};
 const {recovery:_,...rest}=meta;
 if(!isDeepStrictEqual(rest,original))return null;
 return {original,history,allocationId:resource.providerRef,database:c.database,clusterSystemId:c.clusterSystemId,expiresAtMs:c.expiresAtMs};
}
/** Authenticate the terminal reconciliation, not a migration-success receipt.
 * A successor must derive the same task, allocation and migration history. */
export function migrationRecoveryProof(input:Readonly<{attemptId:string;operationId:string;checkpointSha256:string;executionId:string;historyState:AbandonedMigrationHistory;completedAtMs:number;bindingFingerprint:string;history:readonly ExpectedMigration[]}>,secret:string){
 return createHmac("sha256",secret).update(JSON.stringify([RECONCILED_FENCED_MIGRATION,input.attemptId,input.operationId,input.checkpointSha256,input.executionId,input.historyState,input.completedAtMs,input.bindingFingerprint,input.history])).digest("hex");
}
/** Observe only the migration ledger, after the permanent role fence. An
 * absent ledger is not a claim that SQL never ran; all outcomes are discarded
 * and retained, and a successor must verify from scratch. */
export async function observeFencedVerificationMigrationHistory(admin:StandaloneDatabaseAdminConfiguration,scope:Readonly<{projectId:string;allocationId:string;database:string;history:readonly ExpectedMigration[]}>):Promise<AbandonedMigrationHistory>{
 const names=deriveAppDatabaseNames(scope.projectId,"verification",scope.allocationId);
 need(names.database===scope.database&&admin.fence.applicationSystemId!==admin.fence.platformSystemId);
 return admin.connect(scope.database,async (session):Promise<AbandonedMigrationHistory>=>{
  const identity=await session.query("SELECT current_database() AS db, system_identifier::text AS sid, NOT pg_is_in_recovery() AS writable, current_user=session_user AS direct, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin FROM pg_control_system()");
  need(identity.rows.length===1&&identity.rows[0]?.db===scope.database&&identity.rows[0]?.sid===admin.fence.applicationSystemId&&identity.rows[0]?.writable===true&&identity.rows[0]?.direct===true&&identity.rows[0]?.admin===true);
  const roles=await session.query("SELECT count(*)=2 AND bool_and(NOT rolcanlogin AND NOT has_database_privilege(rolname,$1::text,'CONNECT')) AS closed FROM pg_roles WHERE rolname IN ($2,$3)",[scope.database,names.migrationRole,names.runtimeRole]);
  need(roles.rows.length===1&&roles.rows[0]?.closed===true);
  const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE usename=ANY($1::text[])",[[names.migrationRole,names.runtimeRole]]);
  need(active.rows.length===1&&active.rows[0]?.active==="0");
  await session.query("BEGIN READ ONLY");
  try{
   await session.query("SET LOCAL search_path=pg_catalog");await session.query("SET LOCAL statement_timeout='5s'");
   const ledger=await session.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present");
   need(ledger.rows.length===1&&typeof ledger.rows[0]?.present==="boolean");
   if(ledger.rows[0]?.present===false)return "absent";
   // Observe as the exact, now NOLOGIN migration role, not as a superuser.
   await session.query(`SET LOCAL ROLE "${names.migrationRole}"`);
   return matchesMigrationHistory(scope.history,await readStandaloneMigrationHistoryRows(session))?"matching":"other";
  }finally{await session.query("ROLLBACK");}
 });
}
/** Reuse the exact GEN9K2X privilege transaction for either environment.
 * Only a trusted caller holding a durable migration claim and executor cleanup
 * fence may invoke this primitive. It never executes generated migration SQL. */
export async function reconcileStandaloneMigrationHistory(input:Readonly<{scope:Pick<VerificationDatabaseScope,"projectId">;environment:"development"|"verification";admin:StandaloneDatabaseAdminConfiguration;database:string;allocationId:string;history:readonly ExpectedMigration[];authorize:()=>Promise<boolean>;runtimeSuspended?:boolean}>){
 const {scope,environment,admin,database,allocationId,authorize}=input;
 const history=parseExpectedMigrationHistory(input.history);
 const names=deriveAppDatabaseNames(scope.projectId,environment,allocationId);
 need(history&&names.database===database&&admin.fence.applicationSystemId!==admin.fence.platformSystemId&&await authorize());
 await reconcileIndependentRuntimePrivileges(admin.connect,admin.fence,{projectId:scope.projectId,environment,allocationId},authorize,async session=>{
  await verifyMigrationHistory(session,history!);
 },input.runtimeSuspended===true);
 need(await authorize());
}
/** Read-only observation shared by diagnostics and private development
 * preview admission. Never grants migration credentials or executes candidate SQL.
 * Caller must still enforce a durable migration/preview exclusion fence before
 * enabling any development DDL dispatcher. */
export async function observeStandaloneMigrationHistory(input:Readonly<{scope:Pick<VerificationDatabaseScope,"projectId">;environment:"development"|"verification";admin:StandaloneDatabaseAdminConfiguration;database:string;allocationId:string;history:readonly ExpectedMigration[]}>){
 const {scope,environment,admin,database,allocationId,history}=input;
 const names=deriveAppDatabaseNames(scope.projectId,environment,allocationId);
 need(names.database===database&&admin.fence.applicationSystemId!==admin.fence.platformSystemId&&!!parseExpectedMigrationHistory(history));
 await admin.connect(database,async session=>{
  const {rows}=await session.query("SELECT current_database() AS db, system_identifier::text AS sid, NOT pg_is_in_recovery() AS writable, current_user=session_user AS direct, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin FROM pg_control_system()");
  need(rows.length===1&&rows[0]?.db===database&&rows[0]?.sid===admin.fence.applicationSystemId&&rows[0]?.writable===true&&rows[0]?.direct===true&&rows[0]?.admin===true);
  const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=$1 AND usename=ANY($2::text[])",[database,[names.migrationRole,names.runtimeRole]]);
  need(active.rows.length===1&&active.rows[0]?.active==="0");
  await session.query("BEGIN READ ONLY");
  try{
   await session.query("SET LOCAL search_path=pg_catalog");
   await session.query("SET LOCAL statement_timeout='5s'");
   await session.query(`SET LOCAL ROLE "${names.migrationRole}"`);
   await verifyMigrationHistory(session,history);
  }finally{await session.query("ROLLBACK");}
 });
}
/** Independent SQL observation after the trusted worker reports strict cleanup.
 * Verify history as the exact migration role, then reconcile only catalog-derived
 * runtime ACLs in the same transaction. Never execute candidate SQL as admin. */
export async function completeVerificationMigration(client:Client,scope:MigrationRunScope,admin:StandaloneDatabaseAdminConfiguration,database:string,allocationId:string,authorize:()=>Promise<boolean>){
 const run=await readVerificationMigrationRun(client,scope,"running");if(!run)throw Error("APP_DATABASE_MIGRATION_CLAIM_DENIED");
 await reconcileStandaloneMigrationHistory({scope,environment:"verification",admin,database,allocationId,history:run.history,authorize});
 const result=await client.buildRun.updateMany({where:{...where(scope,"running"),meta:{equals:{...identity(scope),history:run.history}}},data:{status:"succeeded",completedAt:new Date(),summary:"Isolated migration history and runtime privileges verified"}});
 need(result.count===1);
}

/** Production uses the same history and catalog-derived ACL verifier as the
 * development/verification path. The exact database fence must remain held;
 * this is internal server code and never dispatches migration SQL. */
type ProductionHistoryInput=Readonly<{scope:Pick<VerificationDatabaseScope,"projectId">;admin:StandaloneDatabaseAdminConfiguration;database:string;allocationId:string;history:readonly ExpectedMigration[];fenceBinding:string;authorize:()=>Promise<boolean>}>;
function productionHistoryContext(input:ProductionHistoryInput){
 const {scope,admin,database,allocationId,fenceBinding,authorize}=input;
 const history=parseExpectedMigrationHistory(input.history);
 const names=deriveAppDatabaseNames(scope.projectId,"production",allocationId);
 need(history&&database===names.database&&SHA.test(fenceBinding)&&admin.fence.applicationSystemId!==admin.fence.platformSystemId);
 const binding={projectId:scope.projectId,allocationId};
 return {history:history!,binding,admin,fenceBinding,authorize};
}
export async function reconcileProductionMigrationHistory(input:ProductionHistoryInput){
 const {history,binding,admin,fenceBinding,authorize}=productionHistoryContext(input);
 const held=async()=>{if(!await authorize())return false;const state=await observeProductionRuntimeFence(admin.connect,admin.fence,binding);return state.state==="suspended"&&state.binding===fenceBinding&&await authorize();};
 need(await held());
 await reconcileIndependentRuntimePrivileges(admin.connect,admin.fence,{...binding,environment:"production"},held,session=>verifyMigrationHistory(session,history),true);
 need(await held());
}
/** Reopen only from the exact suspended binding with verified history and
 * privileges. An earlier exact attempt may already have opened the same
 * runtime before failing later; that open state is verified read-only rather
 * than reopened a second time. The caller must also own the durable
 * publication authority. */
export async function reopenProductionMigrationRuntime(input:ProductionHistoryInput){
 const {history,binding,admin,fenceBinding,authorize}=productionHistoryContext(input);
 need(await authorize());
 const observed=await observeProductionRuntimeFence(admin.connect,admin.fence,binding);
 need(await authorize());
 if(observed.state==="open"&&observed.binding===null){
  await verifyOpenProductionRuntime(admin.connect,admin.fence,binding,authorize,session=>verifyMigrationHistory(session,history));
  return;
 }
 need(observed.state==="suspended"&&observed.binding===fenceBinding);
 await reopenProductionRuntime(admin.connect,admin.fence,binding,fenceBinding,authorize,session=>verifyMigrationHistory(session,history));
}

/** Verify history and ACLs for a database which must remain open. */
export async function verifyOpenProductionMigrationRuntime(input:ProductionHistoryInput){
 const {history,binding,admin,authorize}=productionHistoryContext(input);
 await verifyOpenProductionRuntime(admin.connect,admin.fence,binding,authorize,session=>verifyMigrationHistory(session,history));
}
