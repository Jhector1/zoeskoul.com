import "server-only";
import {randomUUID,createHash} from "node:crypto";
import {deriveAppDatabaseNames,observeDevelopmentRuntimeFence} from "@zoeskoul/db";
import {compilePendingAdditiveMigrations} from "./standaloneAdditiveMigrationPolicy";
import {canonicalDevelopmentHistory} from "./standaloneDevelopmentMigrationPlan";
import {observeExistingDataInTransaction,existingDataEvidenceSealMatches,type ExistingDataObservation,type ExistingDataEvidence} from "./standaloneDevelopmentDataPreservation";
import {verifyRecoveryArchive,type RecoveryArchiveReceipt} from "./standaloneExistingDataRecoveryArchive";
import type {ExpectedMigration} from "./standaloneVerificationMigrationJournal";
const denied=()=>Error("APP_DATABASE_ADDITIVE_APPLY_DENIED");
function need(ok:unknown):asserts ok{if(!ok)throw denied();}
/** Internal executor, not a route or authorization grant. Caller must hold the
 * durable development migration claim, verified candidate evidence and exact
 * Runner drain for the full transaction. No generated JS or credentials leave
 * this server. Failure rolls back SQL and Prisma history together. */
export async function applyTrustedAdditiveMigration(input:Readonly<{
 observation:ExistingDataObservation;baseline:ExistingDataEvidence;target:readonly ExpectedMigration[];
 files:readonly Readonly<{path:string;content:string}>[];
 verificationResourceId:string;verificationAllocationId:string;fenceBinding:string;recovery:Parameters<typeof verifyRecoveryArchive>[0];archive:RecoveryArchiveReceipt;
}>){
 const {observation:raw,baseline:rawBaseline,fenceBinding,recovery,archive,verificationResourceId,verificationAllocationId}=input;
 const observation={...raw,scope:{...raw.scope},history:structuredClone(raw.history)};
 const baseline=structuredClone(rawBaseline);
 const {scope,admin,allocationId,database,authorize}=observation;
 const {baseline:history,target}=canonicalDevelopmentHistory(observation.history,input.target);
 const plan=compilePendingAdditiveMigrations(input.files,history,target);
 const names=deriveAppDatabaseNames(scope.projectId,"development",allocationId);
 need(observation.environment==="development"&&database===names.database&&baseline.sourceAllocationId===allocationId&&/^[a-f0-9]{64}$/.test(fenceBinding)&&admin.fence.applicationSystemId!==admin.fence.platformSystemId);
 need(existingDataEvidenceSealMatches(baseline,observation.evidenceKey)&&/^[a-f0-9]{32}$/.test(verificationAllocationId)&&verificationAllocationId!==allocationId&&/^[A-Za-z0-9_-]{1,128}$/.test(verificationResourceId));
 const expectedBinding=createHash("sha256").update(JSON.stringify(["zoebuild-recovery-copy-v1",scope.ownerId,scope.projectId,scope.sourceVersion,scope.attemptId,scope.snapshotSha256,verificationResourceId,verificationAllocationId,allocationId,baseline.seal])).digest("hex");
 need(recovery.binding===expectedBinding&&archive.binding===expectedBinding);
 const held=async()=>{if(!await authorize())return false;const current=await observeDevelopmentRuntimeFence(admin.connect,admin.fence,{projectId:scope.projectId,allocationId});return current.state==="suspended"&&current.binding===fenceBinding&&await authorize();};
 need(await held());
 await verifyRecoveryArchive(recovery,archive,held);
 need(await held());
 return admin.connect(database,async session=>{
  const identity=await session.query("SELECT current_database() AS db, system_identifier::text AS sid, NOT pg_is_in_recovery() AS writable, current_user=session_user AS direct, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin FROM pg_control_system()");
  const row=identity.rows[0];need(identity.rows.length===1&&row?.db===database&&row.sid===admin.fence.applicationSystemId&&row.writable===true&&row.direct===true&&row.admin===true);
  const idle=async()=>{const r=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()",[database]);need(r.rows.length===1&&r.rows[0]?.active==="0");};
  await idle();need(await held());
  await session.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  let committed=false;
  try{
   await session.query("SET LOCAL lock_timeout='5s'");
   await session.query("SET LOCAL statement_timeout='15s'");
   // Lock old ordinary tables before observing or changing any schema. The
   // runtime role remains fenced; no other migration role session is allowed.
   for(const table of baseline.tables){need(typeof table.name==="string"&&table.name.length>0&&!table.name.includes("\0"));await session.query(`LOCK TABLE ONLY public."${table.name.replaceAll('"','""')}" IN ACCESS EXCLUSIVE MODE`);}
   await observeExistingDataInTransaction(session,{...observation,history,authorize:held},baseline);
   await session.query("SET LOCAL search_path=pg_catalog,public");
   await session.query("SET LOCAL standard_conforming_strings=on");
   await session.query(`SET LOCAL ROLE "${names.migrationRole}"`);
   for(const migration of plan){
    need(await held());
    for(const statement of migration.statements){need(await held());await session.query(statement);}
    await session.query('INSERT INTO public._prisma_migrations (id,checksum,finished_at,migration_name,started_at,applied_steps_count) VALUES ($1,$2,clock_timestamp(),$3,transaction_timestamp(),1)',[randomUUID(),migration.checksum,migration.name]);
   }
   await session.query("RESET ROLE");
   const evidence=await observeExistingDataInTransaction(session,{...observation,history:target,authorize:held},baseline);
   await idle();need(await held());
   await session.query("COMMIT");committed=true;
   return evidence;
  }finally{if(!committed)await session.query("ROLLBACK");}
 });
}
