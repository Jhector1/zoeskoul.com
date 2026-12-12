import "server-only";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,observeProductionRuntimeFence,type AdminSession} from "@zoeskoul/db";
import type {StandaloneDatabaseAdminConfiguration,DatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {matchesMigrationHistory,parseExpectedMigrationHistory,readStandaloneMigrationHistoryRows,type ExpectedMigration} from "./standaloneVerificationMigrationJournal";

const denied=()=>Error("APP_DATABASE_DEVELOPMENT_HISTORY_RECONCILIATION_REQUIRED");
/** Applied migrations are immutable. A candidate may only append new migrations
 * after the exact saved baseline. Empty baseline denotes initial provisioning,
 * never permission to reset a previously populated database. */
export function canonicalDevelopmentHistory(baselineInput:unknown,targetInput:unknown){
 const baseline=Array.isArray(baselineInput)&&baselineInput.length===0?[]:parseExpectedMigrationHistory(baselineInput);
 const target=parseExpectedMigrationHistory(targetInput);
 if(!baseline||!target||!isDeepStrictEqual(baseline,target.slice(0,baseline.length)))throw denied();
 return {baseline,target};
}
export function planDevelopmentMigration(baselineInput:unknown,targetInput:unknown,applied:readonly Record<string,unknown>[]){
 const {baseline,target}=canonicalDevelopmentHistory(baselineInput,targetInput);
 if(!matchesMigrationHistory(baseline,applied))throw denied();
 const pending=target.slice(baseline.length);
 return {kind:baseline.length===0?"initial" as const:pending.length?"append" as const:"unchanged" as const,baseline,target,pending};
}
/** Shared pristine-schema check, including absence of migration metadata. */
export async function assertPristineMigrationSchema(session:AdminSession){
   const empty=await session.query(`SELECT NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public') AND NOT EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public') AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') AS empty`);
   if(empty.rows.length!==1||empty.rows[0]?.empty!==true)throw denied();
}
export type DevelopmentMigrationPlanInput=Readonly<{scope:DatabaseScope;admin:StandaloneDatabaseAdminConfiguration;database:string;allocationId:string;baseline:readonly ExpectedMigration[];target:readonly ExpectedMigration[];authorize:()=>Promise<boolean>}>;
/** Read-only preflight, not a lease or dispatch grant. An absent history table
 * is valid only for a pristine public schema and an empty saved baseline.
 * This validates migration history, not arbitrary semantic schema drift. */
async function observePersistentMigrationPlan(input:DevelopmentMigrationPlanInput,environment:"development"|"production"){
 const {scope,admin,database,allocationId,authorize}=input;
 const {baseline,target}=canonicalDevelopmentHistory(input.baseline,input.target);
 const names=deriveAppDatabaseNames(scope.projectId,environment,allocationId);
 if(names.database!==database||!/^\d{1,20}$/.test(admin.fence.applicationSystemId)||!/^\d{1,20}$/.test(admin.fence.platformSystemId)||admin.fence.applicationSystemId===admin.fence.platformSystemId||admin.fence.maintenanceDatabase!=="postgres"||!await authorize())throw denied();
 const plan=await admin.connect(database,async session=>{
  const identity=await session.query("SELECT current_database() AS db, system_identifier::text AS sid, NOT pg_is_in_recovery() AS writable, current_user=session_user AS direct, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin FROM pg_control_system()");
  const row=identity.rows[0];if(identity.rows.length!==1||row?.db!==database||row.sid!==admin.fence.applicationSystemId||row.writable!==true||row.direct!==true||row.admin!==true)throw denied();
  const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=$1 AND usename=ANY($2::text[])",[database,[names.migrationRole,names.runtimeRole]]);
  if(active.rows.length!==1||active.rows[0]?.active!=="0")throw denied();
  await session.query("BEGIN READ ONLY");
  try{
   await session.query("SET LOCAL search_path=pg_catalog");
   await session.query("SET LOCAL statement_timeout='5s'");
   await session.query(`SET LOCAL ROLE "${names.migrationRole}"`);
   const present=await session.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present");
   if(present.rows.length!==1||typeof present.rows[0]?.present!=="boolean")throw denied();
   if(present.rows[0].present===true){
    // A history table with no trusted saved baseline may indicate interrupted DDL.
    // Do not infer a clean initial database from an empty migration ledger.
    if(baseline.length===0)throw denied();
    return planDevelopmentMigration(baseline,target,await readStandaloneMigrationHistoryRows(session));
   }
   await assertPristineMigrationSchema(session);
   return planDevelopmentMigration(baseline,target,[]);
  }finally{await session.query("ROLLBACK");}
 });
 if(!await authorize())throw denied();
 return plan;
}

export function observeDevelopmentMigrationPlan(input:DevelopmentMigrationPlanInput){return observePersistentMigrationPlan(input,"development");}
/** Production preflight is read-only and does not establish a migration claim.
 * The caller must hold a durable publication operation and the exact runtime
 * exclusion fence. Never infer a baseline from whatever happens to be in SQL. */
export async function observeProductionMigrationPlan(input:DevelopmentMigrationPlanInput & Readonly<{fenceBinding:string}>){
 const scope=Object.freeze({...input.scope});
 const {admin,allocationId,fenceBinding}=input;
 if(!/^[a-f0-9]{64}$/.test(fenceBinding)||!Number.isSafeInteger(scope.sourceVersion)||scope.sourceVersion<1)throw denied();
 const held=async()=>{
  if(!await input.authorize())return false;
  const state=await observeProductionRuntimeFence(admin.connect,admin.fence,{projectId:scope.projectId,allocationId});
  return state.state==="suspended"&&state.binding===fenceBinding&&await input.authorize();
 };
 return observePersistentMigrationPlan({...input,scope,authorize:held},"production");
}
