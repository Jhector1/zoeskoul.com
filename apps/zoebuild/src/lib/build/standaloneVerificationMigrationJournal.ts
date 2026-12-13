import "server-only";
import {createHmac} from "node:crypto";
import { deriveAppDatabaseNames, reconcileIndependentRuntimePrivileges, observeProductionRuntimeFence, reopenProductionRuntime, verifyOpenProductionRuntime, type PrismaClient, type AdminSession } from "@zoeskoul/db";
import type { StandaloneDatabaseAdminConfiguration, VerificationDatabaseScope } from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";

const PROVIDER="zoebuild-verification-migration-v1";
const SHA=/^[a-f0-9]{64}$/;
const NAME=/^[A-Za-z0-9_-]{1,255}$/;
export type ExpectedMigration=Readonly<{name:string;checksum:string}>;
export type MigrationRunScope=VerificationDatabaseScope & Readonly<{resourceId:string;bindingFingerprint:string}>;
/** Canonical resource binding shared by credential authority and verified save. */
export function verificationMigrationBindingFingerprint(scope:VerificationDatabaseScope,resource:Readonly<{id:string;providerRef:string;secretRef:string;migrationSecretRef:string;database:string;clusterSystemId:string;expiresAtMs:number}>,secret:string,copyPlan?:Readonly<{baseline:readonly ExpectedMigration[];target:readonly ExpectedMigration[]}>){
 // An allocation requiring copied records must never be reinterpreted as an
 // empty verification database, including during an authority poll.
 return createHmac("sha256",secret).update(JSON.stringify([PROVIDER,scope.ownerId,scope.projectId,scope.sourceVersion,scope.attemptId,scope.snapshotSha256,resource.id,resource.providerRef,resource.secretRef,resource.migrationSecretRef,resource.database,resource.clusterSystemId,resource.expiresAtMs,...(copyPlan?["existing-data-copy-v1",copyPlan.baseline,copyPlan.target]:[])])).digest("hex");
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
 * privileges. The caller must also own the durable publication authority. */
export async function reopenProductionMigrationRuntime(input:ProductionHistoryInput){
 const {history,binding,admin,fenceBinding,authorize}=productionHistoryContext(input);
 await reopenProductionRuntime(admin.connect,admin.fence,binding,fenceBinding,authorize,session=>verifyMigrationHistory(session,history));
}

/** Verify history and ACLs for a database which must remain open. */
export async function verifyOpenProductionMigrationRuntime(input:ProductionHistoryInput){
 const {history,binding,admin,authorize}=productionHistoryContext(input);
 await verifyOpenProductionRuntime(admin.connect,admin.fence,binding,authorize,session=>verifyMigrationHistory(session,history));
}
