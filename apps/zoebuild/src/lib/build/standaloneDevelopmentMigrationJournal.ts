import "server-only";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,observeDevelopmentRuntimeFence,setDevelopmentRuntimeFence,assertIndependentRuntimePrivileges,type Prisma,type PrismaClient} from "@zoeskoul/db";
import type {DatabaseScope,StandaloneDatabaseAdminConfiguration} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {canonicalDevelopmentHistory,observeDevelopmentMigrationPlan} from "./standaloneDevelopmentMigrationPlan";
import {reconcileStandaloneMigrationHistory,observeStandaloneMigrationHistory,type ExpectedMigration} from "./standaloneVerificationMigrationJournal";

export const DEVELOPMENT_MIGRATION_PROVIDER="zoebuild-development-migration-v1";
const DATABASE_PROVIDER="zoebuild-independent-postgres-v1";
const SHA=/^[a-f0-9]{64}$/;
const ATTEMPT=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ID=/^[A-Za-z0-9_-]{1,128}$/;
export type DevelopmentMigrationScope=DatabaseScope & Readonly<{attemptId:string;snapshotSha256:string;resourceId:string;allocationId:string;authorityFingerprint:string;baseline:readonly ExpectedMigration[];history:readonly ExpectedMigration[]}>;
const need=(ok:unknown)=>{if(!ok)throw Error("APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");};
function canonical(input:DevelopmentMigrationScope){
 const s=structuredClone(input);
 need(ID.test(s.ownerId)&&ID.test(s.projectId)&&ID.test(s.resourceId)&&ATTEMPT.test(s.attemptId)&&SHA.test(s.snapshotSha256)&&SHA.test(s.authorityFingerprint)&&/^[a-f0-9]{32}$/.test(s.allocationId)&&Number.isSafeInteger(s.sourceVersion)&&s.sourceVersion>=0&&s.sourceVersion<2147483647);
 const {baseline,target}=canonicalDevelopmentHistory(s.baseline,s.history);
 return {...s,baseline,history:target};
}
const runId=(attempt:string)=>`development:${attempt}`;
const where=(s:DevelopmentMigrationScope,status:"queued"|"running"|"succeeded")=>({id:runId(s.attemptId),buildProjectId:s.projectId,operation:"migrate" as const,provider:DEVELOPMENT_MIGRATION_PROVIDER,sourceVersion:s.sourceVersion,status});
function meta(s:ReturnType<typeof canonical>,clusterSystemId:string){return {kind:DEVELOPMENT_MIGRATION_PROVIDER,ownerId:s.ownerId,resourceId:s.resourceId,allocationId:s.allocationId,clusterSystemId,snapshotSha256:s.snapshotSha256,authorityFingerprint:s.authorityFingerprint,targetVersion:s.sourceVersion+1,runtimeFence:"v1",baseline:s.baseline,history:s.history};}
/** An unfinished migration, or a successful migration for a not-yet-saved
 * candidate, closes OLD runtime access, including existing authority polls.
 * Before DDL a separate executor drain/revocation fence must ALSO be held. */
export async function hasBlockingDevelopmentMigration(client:Pick<Prisma.TransactionClient,"$queryRaw">,projectId:string,sourceVersion:number,excludeRunId:string|null=null){
 const rows=await client.$queryRaw<Array<{blocked:boolean}>>`SELECT EXISTS(SELECT 1 FROM "BuildRun" WHERE "buildProjectId"=${projectId} AND provider=${DEVELOPMENT_MIGRATION_PROVIDER} AND (${excludeRunId}::text IS NULL OR id<>${excludeRunId}::text) AND (status<>'succeeded' OR "sourceVersion" IS NULL OR meta::jsonb->'promotedVersion' IS DISTINCT FROM to_jsonb("sourceVersion"::bigint+1) OR "sourceVersion">=${sourceVersion})) AS blocked`;
 return rows.length!==1||rows[0]?.blocked!==false;
}
async function lockResource(tx:Prisma.TransactionClient,s:Pick<DevelopmentMigrationScope,"ownerId"|"projectId"|"sourceVersion"|"resourceId"|"allocationId">,admin:StandaloneDatabaseAdminConfiguration){
 const {fence}=admin,names=deriveAppDatabaseNames(s.projectId,"development",s.allocationId);
 need(/^\d{1,20}$/.test(fence.applicationSystemId)&&/^\d{1,20}$/.test(fence.platformSystemId)&&fence.applicationSystemId!==fence.platformSystemId&&fence.maintenanceDatabase==="postgres");
 const rows=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${s.projectId} AND c."ownerId"=${s.ownerId} AND c."currentVersion"=${s.sourceVersion} AND c."archivedAt" IS NULL AND b.status='draft' AND b."stackId"='tanstack-start-v1' AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${fence.platformSystemId} FROM pg_control_system()) AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261204200000_zoebuild_independent_database_journal' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) FOR UPDATE OF b,c`;
 need(rows.length===1&&rows[0]?.id===s.projectId);
 const resources=await tx.buildResource.findMany({where:{buildProjectId:s.projectId,type:"database",provider:DATABASE_PROVIDER,config:{path:["environment"],equals:"development"}},select:{id:true,status:true,providerRef:true,secretRef:true,config:true}});
 const row=resources[0],c=row?.config;
 need(resources.length===1&&row?.id===s.resourceId&&row.status==="ready"&&row.providerRef===s.allocationId&&typeof row.secretRef==="string"&&row.secretRef.startsWith("zoebuild-secret:v1:")&&c&&typeof c==="object"&&!Array.isArray(c)&&c.schemaVersion===1&&c.ownerId===s.ownerId&&c.environment==="development"&&c.allocationId===s.allocationId&&c.clusterSystemId===fence.applicationSystemId&&c.database===names.database&&typeof c.migrationSecretRef==="string"&&c.migrationSecretRef.startsWith("zoebuild-secret:v1:")&&c.migrationSecretRef!==row.secretRef);
 return names.database;
}
type Input=Readonly<{scope:DevelopmentMigrationScope;admin:StandaloneDatabaseAdminConfiguration;authorize:()=>Promise<boolean>}>;
/** This is the durable admission primitive for a future private dispatcher.
 * Caller must derive baseline/target from owned signed source, not HTTP input.
 * No Runner dispatch, credential release or DDL is performed here. */
export async function admitDevelopmentMigration(client:PrismaClient,input:Input){
 const s=canonical(input.scope),{admin,authorize}=input;
 need(await authorize());
 const database=await client.$transaction(tx=>lockResource(tx,s,admin));
 const plan=await observeDevelopmentMigrationPlan({scope:s,admin,database,allocationId:s.allocationId,baseline:s.baseline,target:s.history,authorize});
 need(await authorize());
 await client.$transaction(async tx=>{
  need(await lockResource(tx,s,admin)===database);
  need(!await hasBlockingDevelopmentMigration(tx,s.projectId,s.sourceVersion));
  await tx.buildRun.create({data:{...where(s,"queued"),meta:meta(s,admin.fence.applicationSystemId),summary:"Development schema migration admitted"},select:{id:true}});
 });
 return plan;
}
/** Claim once, after the caller has proved native preview and application DB
 * sessions are drained and new runtime admission is fenced. The claim alone
 * cannot prove the remote executor has stopped; do not wire DDL before that. */
export async function claimDevelopmentMigration(client:PrismaClient,input:Input){
 const s=canonical(input.scope),{admin,authorize}=input;
 need(await authorize());
 await client.$transaction(async tx=>{
  await lockResource(tx,s,admin);
  const result=await tx.buildRun.updateMany({where:{...where(s,"queued"),meta:{equals:meta(s,admin.fence.applicationSystemId)}},data:{status:"running",startedAt:new Date()}});
  need(result.count===1);
 });
}
/** Read-only exact journal check for private authority polling. Never claim or
 * repair a missing or mismatched row on a poll. */
export async function readDevelopmentMigrationRun(client:Pick<PrismaClient,"buildRun">,scope:DevelopmentMigrationScope,applicationSystemId:string,status:"queued"|"running"|"succeeded"){
 const s=canonical(scope);
 return !!await client.buildRun.findFirst({where:{...where(s,status),meta:{equals:meta(s,applicationSystemId)}},select:{id:true}});
}
/** After authenticated worker receipt + strict cleanup, the dispatcher calls
 * this exact history/ACL reconciler. Unknown outcomes stay running, never
 * silently replay DDL. No automatic failure clearing or database recreation. */
export async function completeDevelopmentMigration(client:PrismaClient,input:Input){
 const s=canonical(input.scope),{admin,authorize}=input,expected=meta(s,admin.fence.applicationSystemId);
 const current=async()=>{
  if(!await authorize())return false;
  return !!await client.$transaction(async tx=>{
   await lockResource(tx,s,admin);
   return tx.buildRun.findFirst({where:{...where(s,"running"),meta:{equals:expected}},select:{id:true}});
  });
 };
 need(await current());
 const database=deriveAppDatabaseNames(s.projectId,"development",s.allocationId).database;
 await reconcileStandaloneMigrationHistory({scope:s,environment:"development",admin,database,allocationId:s.allocationId,history:s.history,authorize:current,runtimeSuspended:true});
 need(await authorize());
 await client.$transaction(async tx=>{
  await lockResource(tx,s,admin);
  const result=await tx.buildRun.updateMany({where:{...where(s,"running"),meta:{equals:expected}},data:{status:"succeeded",completedAt:new Date(),summary:"Development migration history and runtime privileges verified"}});
  need(result.count===1);
 });
}
/** Transactional source-promotion guard. The existing writer holds the project
 * head lock. Require the exact candidate's succeeded development journal and
 * immutable allocation, in addition to the existing verification proof. */
export async function lockDevelopmentMigrationReadiness(tx:Prisma.TransactionClient,input:Readonly<{ownerId:string;projectId:string;sourceVersion:number;snapshotSha256:string;history:readonly ExpectedMigration[];applicationSystemId:string}>){
 const {ownerId,projectId,sourceVersion,snapshotSha256,history,applicationSystemId}=input;
 const rows=await tx.$queryRaw<Array<{id:string;meta:unknown;resourceId:string;allocationId:string;config:unknown;secretRef:string|null;completedAt:Date}>>`SELECT m.id,m.meta,r.id AS "resourceId",r."providerRef" AS "allocationId",r.config,r."secretRef",m."completedAt" FROM "BuildRun" m JOIN "BuildResource" r ON r."buildProjectId"=m."buildProjectId" AND r.id=(m.meta::jsonb->>'resourceId') WHERE m."buildProjectId"=${projectId} AND m.meta::jsonb->>'snapshotSha256'=${snapshotSha256} AND m."sourceVersion"=${sourceVersion} AND m.operation='migrate' AND m.provider=${DEVELOPMENT_MIGRATION_PROVIDER} AND m.status='succeeded' AND m."errorCode" IS NULL AND m."completedAt" IS NOT NULL AND r.type='database' AND r.provider=${DATABASE_PROVIDER} AND r.status='ready' FOR SHARE OF m,r`;
 need(rows.length===1);const row=rows[0]!;
 const m=row.meta as Record<string,unknown>|null,c=row.config as Record<string,unknown>|null;
 need(m&&c&&typeof m==="object"&&!Array.isArray(m)&&typeof c==="object"&&!Array.isArray(c)&&typeof row.resourceId==="string"&&ID.test(row.resourceId)&&typeof row.allocationId==="string"&&/^[a-f0-9]{32}$/.test(row.allocationId)&&row.completedAt instanceof Date&&Number.isFinite(row.completedAt.getTime())&&row.completedAt.getTime()<=Date.now());
 const attemptId=typeof row.id==="string"&&row.id.startsWith("development:")?row.id.slice("development:".length):"";
 need(ATTEMPT.test(attemptId));
 const names=deriveAppDatabaseNames(projectId,"development",row.allocationId);
 need(c!.schemaVersion===1&&c!.environment==="development"&&c!.ownerId===ownerId&&c!.clusterSystemId===applicationSystemId&&c!.allocationId===row.allocationId&&c!.database===names.database&&typeof row.secretRef==="string"&&row.secretRef.startsWith("zoebuild-secret:v1:")&&typeof c!.migrationSecretRef==="string"&&c!.migrationSecretRef.startsWith("zoebuild-secret:v1:")&&c!.migrationSecretRef!==row.secretRef);
 need(typeof m!.authorityFingerprint==="string"&&SHA.test(m!.authorityFingerprint));
 const parsed=canonicalDevelopmentHistory(m!.baseline,history);
 const expected=meta(canonical({ownerId,projectId,sourceVersion,attemptId,snapshotSha256,resourceId:row.resourceId,allocationId:row.allocationId,authorityFingerprint:m!.authorityFingerprint as string,baseline:parsed.baseline,history:parsed.target}),applicationSystemId);
 need(isDeepStrictEqual(m,expected));
 // Never promote over another unresolved development attempt. A completed
 // migration can be reused with fresh verification evidence for the same bytes.
 need(!await hasBlockingDevelopmentMigration(tx,projectId,sourceVersion,row.id));
 return {id:row.id,projectId,expected};
}
/** Only called after source CAS by the canonical writer, in its transaction. */
export async function consumeDevelopmentMigrationReadiness(tx:Prisma.TransactionClient,binding:Awaited<ReturnType<typeof lockDevelopmentMigrationReadiness>>,sourceVersion:number){
 need(sourceVersion===binding.expected.targetVersion);
 const result=await tx.buildRun.updateMany({where:{id:binding.id,buildProjectId:binding.projectId,provider:DEVELOPMENT_MIGRATION_PROVIDER,operation:"migrate",status:"succeeded",sourceVersion:sourceVersion-1,meta:{equals:binding.expected}},data:{meta:{...binding.expected,promotedVersion:sourceVersion}}});
 need(result.count===1);
}


/** A database fence survives process death. The role marker is the exact
 * signed-ticket digest; a manually disabled role or another attempt is never
 * reopened. The canonical project/head lock prevents another admission while
 * restoring the role after durable source promotion. No generated SQL here. */
export async function reopenPromotedDevelopmentRuntime(client:PrismaClient,input:Readonly<{scope:DatabaseScope;resourceId:string;allocationId:string;admin:StandaloneDatabaseAdminConfiguration;history:readonly ExpectedMigration[];binding:string;authorize:()=>Promise<boolean>}>){
 const {scope,resourceId,allocationId,admin,history,binding,authorize}=input;
 need(SHA.test(binding)&&await authorize());
 await client.$transaction(async tx=>{
  const database=await lockResource(tx,{...scope,resourceId,allocationId},admin);
  need(!await hasBlockingDevelopmentMigration(tx,scope.projectId,scope.sourceVersion));
  const rows=await tx.buildRun.findMany({where:{buildProjectId:scope.projectId,operation:"migrate",provider:DEVELOPMENT_MIGRATION_PROVIDER,status:"succeeded",sourceVersion:scope.sourceVersion-1,errorCode:null,completedAt:{not:null}},select:{id:true,meta:true}});
  need(rows.length===1);
  const row=rows[0]!,m=row.meta;
  if(!m||typeof m!=="object"||Array.isArray(m)||typeof m.snapshotSha256!=="string"||!row.id.startsWith("development:"))throw Error("APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");
  const plan=canonicalDevelopmentHistory(m.baseline,history);
  const expected=meta(canonical({...scope,sourceVersion:scope.sourceVersion-1,attemptId:row.id.slice("development:".length),snapshotSha256:m.snapshotSha256,resourceId,allocationId,authorityFingerprint:binding,baseline:plan.baseline,history:plan.target}),admin.fence.applicationSystemId);
  need(isDeepStrictEqual(m,{...expected,promotedVersion:scope.sourceVersion})&&await authorize());
  const fenceScope={projectId:scope.projectId,allocationId};
  const current=await observeDevelopmentRuntimeFence(admin.connect,admin.fence,fenceScope);
  if(current.state==="open")return; // Another authorized resolve completed it.
  need(current.binding===binding);
  // Both observations run while the exact promoted platform head is locked.
  // The existing migration role remains restricted to its isolated database.
  await observeStandaloneMigrationHistory({scope,environment:"development",admin,database,allocationId,history});
  await assertIndependentRuntimePrivileges(admin.connect,admin.fence,{...fenceScope,environment:"development"},true);
  await setDevelopmentRuntimeFence(admin.connect,admin.fence,fenceScope,"open",binding,authorize);
 },{timeout:30_000});
}
