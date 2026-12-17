import "server-only";
import {randomUUID} from "node:crypto";
import {type AdminSession,deriveAppDatabaseNames,initialProductionRuntimeFenceBinding,withProductionMigrationTransaction,withOpenProductionAdditiveMigrationTransaction} from "@zoeskoul/db";
import {assertPristineMigrationSchema,canonicalDevelopmentHistory,type DevelopmentMigrationPlanInput} from "./standaloneDevelopmentMigrationPlan";
import {compileInitialAdditiveMigrations,compileOnlineProductionMigrations,type TrustedAdditiveMigration} from "./standaloneAdditiveMigrationPolicy";
import {matchesMigrationHistory,readStandaloneMigrationHistoryRows} from "./standaloneVerificationMigrationJournal";
const denied=()=>Error("APP_DATABASE_PRODUCTION_INITIAL_MIGRATION_DENIED");
function need(ok:unknown):asserts ok{if(!ok)throw denied();}
/** First publication only. Trusted caller must own durable publication claim,
 * verified saved source and initial allocation. Never reset or retry DDL.
 * Runtime remains fenced; history/ACL reconciliation is a separate operation. */
export async function applyProductionInitialMigration(input:DevelopmentMigrationPlanInput & Readonly<{fenceBinding:string;files:readonly Readonly<{path:string;content:string}>[]}>){
 const scope=Object.freeze({...input.scope});
 const {admin,database,allocationId,fenceBinding,authorize}=input;
 const {baseline,target}=canonicalDevelopmentHistory(input.baseline,input.target);
 const names=deriveAppDatabaseNames(scope.projectId,"production",allocationId);
 need(baseline.length===0&&typeof scope.ownerId==="string"&&scope.ownerId.length>0&&Number.isSafeInteger(scope.sourceVersion)&&scope.sourceVersion>0&&database===names.database&&fenceBinding===initialProductionRuntimeFenceBinding(scope.projectId,allocationId));
 const plan=compileInitialAdditiveMigrations(input.files,target);
 await withProductionMigrationTransaction(admin.connect,admin.fence,{projectId:scope.projectId,allocationId},fenceBinding,authorize,async session=>{
  await assertPristineMigrationSchema(session);
  const schemas=await session.query("SELECT NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname<>'public' AND nspname<>'information_schema' AND nspname !~ '^pg_') AS supported");
  need(schemas.rows.length===1&&schemas.rows[0]?.supported===true);
  need(await authorize()===true);
  // Prisma metadata is owned by the migration role and excluded from runtime grants.
  await session.query(`CREATE TABLE public._prisma_migrations (
    id VARCHAR(36) PRIMARY KEY NOT NULL,
    checksum VARCHAR(64) NOT NULL,
    finished_at TIMESTAMPTZ,
    migration_name VARCHAR(255) NOT NULL,
    logs TEXT,
    rolled_back_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_steps_count INTEGER NOT NULL DEFAULT 0
  )`);
  await executeMigrationPlan(session,plan,authorize);
  need(matchesMigrationHistory(target,await readStandaloneMigrationHistoryRows(session))&&await authorize()===true);
 });
 return {history:target,runtime:"suspended" as const};
}

async function executeMigrationPlan(session:AdminSession,plan:readonly TrustedAdditiveMigration[],authorize:()=>Promise<boolean>){
 for(const migration of plan){
  for(const statement of migration.statements){need(await authorize()===true);await session.query(statement);}
  need(await authorize()===true);
  await session.query('INSERT INTO public._prisma_migrations (id,checksum,finished_at,migration_name,started_at,applied_steps_count) VALUES ($1,$2,clock_timestamp(),$3,transaction_timestamp(),1)',[randomUUID(),migration.checksum,migration.name]);
 }
}
/** New-table-only append on the existing production allocation. The saved
 * baseline must match the SQL journal exactly; unknown commit results must
 * remain in the durable publication journal, not replay DDL. */
export async function applyProductionOnlineMigration(input:DevelopmentMigrationPlanInput & Readonly<{files:readonly Readonly<{path:string;content:string}>[]}>){
 const {scope,admin,database,allocationId,authorize}=input;
 const {baseline,target}=canonicalDevelopmentHistory(input.baseline,input.target);
 const names=deriveAppDatabaseNames(scope.projectId,"production",allocationId);
 need(baseline.length>0&&target.length>baseline.length&&typeof scope.ownerId==="string"&&scope.ownerId.length>0&&Number.isSafeInteger(scope.sourceVersion)&&scope.sourceVersion>0&&database===names.database);
 const plan=compileOnlineProductionMigrations(input.files,baseline,target);
 await withOpenProductionAdditiveMigrationTransaction(admin.connect,admin.fence,{projectId:scope.projectId,allocationId},authorize,async session=>{
  need(matchesMigrationHistory(baseline,await readStandaloneMigrationHistoryRows(session))&&await authorize()===true);
  await executeMigrationPlan(session,plan,authorize);
  need(matchesMigrationHistory(target,await readStandaloneMigrationHistoryRows(session))&&await authorize()===true);
 });
 return {history:target,runtime:"open" as const};
}
