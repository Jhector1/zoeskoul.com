import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {resolveAuthorityPlatformIdentity} from "../../../scripts/zoebuild-worker-platform-identity.cjs";
import "server-only";
import {configuredStandaloneDatabaseTransport} from "./standaloneDatabaseTransport";
import {createHmac,createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,observeDevelopmentRuntimeFence,setDevelopmentRuntimeFence,type PrismaClient} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {configuredStandaloneDatabaseAdmin,createStandaloneDatabaseCredentialResolver,verifyStandaloneDatabaseAdmission,type DatabaseScope,type StandaloneDatabaseAdminConfiguration} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {standaloneDraftEnabled} from "./zoeStandaloneDraftAuthority";
import {requireRunnerActorKey} from "../server/runnerActorKey";
import {checkZoeAgentExecution} from "./zoeAgentExecution";
import {expectedStandaloneDevelopmentHistory} from "./standaloneDevelopmentSchemaAdmission";
import {parseExpectedMigrationHistory} from "./standaloneVerificationMigrationJournal";
import {canonicalDevelopmentHistory,observeDevelopmentMigrationPlan} from "./standaloneDevelopmentMigrationPlan";
import {admitDevelopmentMigration,claimDevelopmentMigration,completeDevelopmentMigration,readDevelopmentMigrationRun,hasBlockingDevelopmentMigration,type DevelopmentMigrationScope} from "./standaloneDevelopmentMigrationJournal";
import {developmentMigrationAuthorityKey,signDevelopmentMigrationTicket,readDevelopmentMigrationTicket,equalDevelopmentMigrationTag,DEVELOPMENT_MIGRATION_TICKET_TTL_MS,type DevelopmentMigrationTicket} from "./standaloneDevelopmentMigrationTicket";
import type {prepareOwnedStandaloneDraftDependencies} from "./zoeStandaloneDraftDependencies";

const PROVIDER="zoebuild-independent-postgres-v1";
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Env=Readonly<Record<string,string|undefined>>;
type Identity=DatabaseScope & Readonly<{attemptId:string;snapshotSha256:string}>;
type ExecutionIdentity=Identity & Readonly<{operationId:string;executionId:string;checkpointSha256:string;actorKey:string}>;
function need(ok:unknown):asserts ok{if(!ok)throw Error("APP_DATABASE_DEVELOPMENT_MIGRATION_AUTHORITY_DENIED");}
function enabled(s:Identity,env:Env){
 return standaloneDraftEnabled(s,env)&&UUID.test(s.attemptId)&&SHA.test(s.snapshotSha256)&&typeof env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET==="string"&&env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET.length>=32&&!!developmentMigrationAuthorityKey(env);
}
function privateTransport(env:Env){
 const transport=configuredStandaloneDatabaseTransport(env);
 need(transport);
 return {port:transport.port,caPem:transport.caPem};
}
/** DB-derived allocation and live execution/checkpoint fence. The ticket is
 * signed server-side; neither an HTTP caller nor the Runner supplies the
 * saved baseline, target history, owner or allocation. */
async function readBinding(client:PrismaClient,s:ExecutionIdentity,admin:StandaloneDatabaseAdminConfiguration,env:Env){
 need(enabled(s,env));const key=developmentMigrationAuthorityKey(env)!;
 const {port,caPem}=privateTransport(env);
 const platformIdentity=resolveAuthorityPlatformIdentity(env);need(platformIdentity);
 const [identity]=await client.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()=${platformIdentity.database} AND current_schema()='public' AND inet_server_port()=${platformIdentity.port} AND (${platformIdentity.role}::text IS NULL OR (current_user::text=${platformIdentity.role}::text AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int)) AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${admin.fence.platformSystemId} FROM pg_control_system()) AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261204200000_zoebuild_independent_database_journal' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok`;
 need(identity?.ok===true&&equalDevelopmentMigrationTag(s.actorKey,await requireRunnerActorKey(s.ownerId)));
 await checkZoeAgentExecution({client,userId:s.ownerId,buildProjectId:s.projectId,sourceVersion:s.sourceVersion,executionId:s.executionId,operationId:s.operationId});
 const checkpoint=await client.$queryRaw<Array<{ok:boolean}>>`SELECT EXISTS(SELECT 1 FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${s.projectId} AND "userId"=${s.ownerId} AND "operationId"=${s.operationId} AND "sourceVersion"=${s.sourceVersion} AND phase='working' AND "commitOutcome" IS NULL AND "contentSha256"=${s.checkpointSha256}) AS ok`;
 need(checkpoint.length===1&&checkpoint[0]?.ok===true);
 if(s.sourceVersion===0)need(await (await import("./initialWorkspaceAuthority")).readActiveInitialWorkspaceExecution(client,{ownerId:s.ownerId,buildProjectId:s.projectId,operationId:s.operationId,executionId:s.executionId}));
 const project=await client.buildProject.findFirst({where:{id:s.projectId,stackId:"tanstack-start-v1",status:"draft",codeProject:{ownerId:s.ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:s.sourceVersion}},select:{resources:{where:{type:"database",provider:PROVIDER,config:{path:["environment"],equals:"development"}},select:{id:true,status:true,providerRef:true,secretRef:true,config:true}}}});
 need(project&&project.resources.length===1);
 const row=project.resources[0]!,c=row.config;
 need(row.status==="ready"&&typeof row.providerRef==="string"&&/^[a-f0-9]{32}$/.test(row.providerRef)&&typeof row.secretRef==="string"&&row.secretRef.startsWith("zoebuild-secret:v1:")&&c&&typeof c==="object"&&!Array.isArray(c)&&c.schemaVersion===1&&c.environment==="development"&&c.ownerId===s.ownerId&&c.clusterSystemId===admin.fence.applicationSystemId&&c.allocationId===row.providerRef&&typeof c.migrationSecretRef==="string"&&c.migrationSecretRef.startsWith("zoebuild-secret:v1:")&&c.migrationSecretRef!==row.secretRef);
 const names=deriveAppDatabaseNames(s.projectId,"development",row.providerRef);
 need(c.database===names.database);
 const bindingFingerprint=createHmac("sha256",Buffer.from(key,"hex")).update(JSON.stringify(["zoebuild-development-migration-binding-v1",s.ownerId,s.projectId,s.sourceVersion,s.attemptId,s.snapshotSha256,s.operationId,s.executionId,s.checkpointSha256,s.actorKey,row.id,row.providerRef,row.secretRef,c.migrationSecretRef,names.database,admin.fence.applicationSystemId,admin.fence.platformSystemId,port,caPem])).digest("hex");
 await checkZoeAgentExecution({client,userId:s.ownerId,buildProjectId:s.projectId,sourceVersion:s.sourceVersion,executionId:s.executionId,operationId:s.operationId});
 need(enabled(s,env)&&developmentMigrationAuthorityKey(env)===key);
 return {resourceId:row.id,allocationId:row.providerRef,database:names.database,migrationRole:names.migrationRole,bindingFingerprint,port,caPem};
}
type Prepared=Awaited<ReturnType<typeof prepareOwnedStandaloneDraftDependencies>>;
/** Internal only. Called by the owned prepared-draft bridge AFTER fresh
 * runtime verification. No allocation or DDL; an already-ready development
 * resource is required. Initial migration uses the existing restricted worker. */
export async function issueInitialDevelopmentMigrationTicket(client:PrismaClient,prepared:Prepared,executionId:string,attemptId:string,env:Env=process.env){
 need(prepared.savedHasMigrationSql===false);
 return issueDevelopmentTicket(client,prepared,executionId,attemptId,[],env);
}
/** Called only by the owned draft bridge after observing exact copied runtime evidence. */
export async function issueTrustedDevelopmentMigrationTicket(client:PrismaClient,prepared:Prepared,executionId:string,attemptId:string,env:Env=process.env){
 need(prepared.savedHasMigrationSql===true&&prepared.savedMigrationHistory.length>0);
 const plan=canonicalDevelopmentHistory(prepared.savedMigrationHistory,expectedStandaloneDevelopmentHistory(prepared.request.files));
 const {compilePendingAdditiveMigrations}=await import("./standaloneAdditiveMigrationPolicy");
 compilePendingAdditiveMigrations(prepared.request.files,plan.baseline,plan.target);
 return issueDevelopmentTicket(client,prepared,executionId,attemptId,plan.baseline,env);
}
async function issueDevelopmentTicket(client:PrismaClient,prepared:Prepared,executionId:string,attemptId:string,baseline:DevelopmentMigrationScope["baseline"],env:Env){
 need(prepared.state==="dependencies-prepared-unverified"&&prepared.request.buildProjectId===prepared.projectId&&prepared.request.sourceVersion===prepared.baseVersion&&prepared.request.stackId==="tanstack-start-v1"&&prepared.request.templateId==="tanstack-start-v1"&&prepared.request.browserChecks===undefined&&createHash("sha256").update(JSON.stringify({files:prepared.request.files,binaryFiles:prepared.request.binaryFiles??[]}),"utf8").digest("hex")===prepared.snapshotSha256);
 await prepared.assertCurrent();
 const s:ExecutionIdentity={ownerId:prepared.ownerId,projectId:prepared.projectId,sourceVersion:prepared.baseVersion,attemptId,snapshotSha256:prepared.snapshotSha256,operationId:prepared.operationId,executionId,checkpointSha256:prepared.checkpointSha256,actorKey:await requireRunnerActorKey(prepared.ownerId)};
 need(enabled(s,env));const key=developmentMigrationAuthorityKey(env)!;
 const admin=configuredStandaloneDatabaseAdmin(env);
 await verifyStandaloneDatabaseAdmission(client,admin);
 const binding=await readBinding(client,s,admin,env);
 need(!await client.buildRun.findFirst({where:{id:`development:${attemptId}`},select:{id:true}})&&!await hasBlockingDevelopmentMigration(client,s.projectId,s.sourceVersion));
 const history=expectedStandaloneDevelopmentHistory(prepared.request.files);
 const ticket:DevelopmentMigrationTicket={...s,resourceId:binding.resourceId,allocationId:binding.allocationId,bindingFingerprint:binding.bindingFingerprint,baseline,history,expiresAtMs:Date.now()+DEVELOPMENT_MIGRATION_TICKET_TTL_MS};
 await prepared.assertCurrent();
 need(enabled(s,env)&&developmentMigrationAuthorityKey(env)===key);
 return Object.freeze({ticket:signDevelopmentMigrationTicket(ticket,key),attemptId,snapshotSha256:s.snapshotSha256});
}
/** Service-only callback: existing endpoint authenticates Runner before it
 * reaches this function. All action-specific fields are closed and checked. */
export async function resolveStandaloneDevelopmentMigrationAuthority(value:unknown,env:Env=process.env){
 try{
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>,key=developmentMigrationAuthorityKey(env);
  if(!key)return null;
  const ticket=readDevelopmentMigrationTicket(v.ticket,key);
  if(!ticket||v.actorKey!==ticket.actorKey||v.projectId!==ticket.projectId||v.sourceVersion!==ticket.sourceVersion||v.attemptId!==ticket.attemptId||v.snapshotSha256!==ticket.snapshotSha256||!enabled(ticket,env))return null;
  const action=v.action;
  if(action==="admit"){
   if(Object.keys(v).length!==8||!isDeepStrictEqual(parseExpectedMigrationHistory(v.history),ticket.history))return null;
  }else if(action==="authorize"){
   if(Object.keys(v).length!==8||typeof v.bindingFingerprint!=="string"||!equalDevelopmentMigrationTag(v.bindingFingerprint,ticket.bindingFingerprint))return null;
  }else if(action==="trusted-apply"){
   if(Object.keys(v).length!==8||ticket.baseline.length===0||!Array.isArray(v.files)||!v.files.every(f=>f&&typeof f==="object"&&!Array.isArray(f)&&Object.keys(f).length===2&&typeof f.path==="string"&&typeof f.content==="string"))return null;
  }else if(action!=="resolve"&&action!=="complete"&&action!=="preflight"||Object.keys(v).length!==7)return null;
  // Existing-data tickets never release a migration credential or use the generated Prisma tool.
  if(ticket.baseline.length>0&&(action==="resolve"||action==="authorize"||action==="complete"))return null;
  const admin=configuredStandaloneDatabaseAdmin(env);
  const scope:DevelopmentMigrationScope={ownerId:ticket.ownerId,projectId:ticket.projectId,sourceVersion:ticket.sourceVersion,attemptId:ticket.attemptId,snapshotSha256:ticket.snapshotSha256,resourceId:ticket.resourceId,allocationId:ticket.allocationId,authorityFingerprint:createHash("sha256").update(v.ticket as string,"utf8").digest("hex"),baseline:ticket.baseline,history:ticket.history};
  // Do not pass attemptId/snapshotSha256 to the credential resolver: its
  // structural verification scope discriminator would select the WRONG DB.
  const databaseScope:DatabaseScope={ownerId:scope.ownerId,projectId:scope.projectId,sourceVersion:scope.sourceVersion};
  const current=async()=>{
   if(Date.now()>=ticket.expiresAtMs||!enabled(scope,env)||developmentMigrationAuthorityKey(env)!==key)return null;
   const b=await readBinding(prisma,ticket,admin,env);
   return b.resourceId===scope.resourceId&&b.allocationId===scope.allocationId&&equalDevelopmentMigrationTag(b.bindingFingerprint,ticket.bindingFingerprint)&&Date.now()<ticket.expiresAtMs?b:null;
  };
  const initial=await current();if(!initial)return null;
  const authorize=async()=>{try{return !!await current();}catch{return false;}};
  const journalInput={scope,admin,authorize};
  const claimed=async()=>await authorize()&&await readDevelopmentMigrationRun(prisma,scope,admin.fence.applicationSystemId,"running");
  const fenceScope={projectId:scope.projectId,allocationId:scope.allocationId};
  const running=async()=>{if(!await claimed())return false;const state=await observeDevelopmentRuntimeFence(admin.connect,admin.fence,fenceScope);return state.state==="suspended"&&state.binding===scope.authorityFingerprint;};
  if(action==="authorize")return await running()?{ok:true as const}:null;
  await verifyStandaloneDatabaseAdmission(prisma,admin);
  if(action==="preflight"){
   need(!await prisma.buildRun.findFirst({where:{id:`development:${scope.attemptId}`},select:{id:true}})&&!await hasBlockingDevelopmentMigration(prisma,scope.projectId,scope.sourceVersion)&&await authorize());
   return ticket.baseline.length?{ok:true as const,mode:"trusted-additive" as const}:{ok:true as const};
  }
  if(action==="admit"){
   if(ticket.baseline.length){
    const {readTrustedExistingDataApply}=await import("./standaloneTrustedExistingDataApply");
    const evidence=await readTrustedExistingDataApply(prisma,ticket,admin,env);
    need(evidence&&await authorize());
    // A changed original is rejected before durable admission; the copy is not a live writer fence.
    const {observeExistingDevelopmentData}=await import("./standaloneDevelopmentDataPreservation");
    await observeExistingDevelopmentData({...evidence.observation,authorize},evidence.baseline);
   }
   await admitDevelopmentMigration(prisma,journalInput);
   return {ok:true as const};
  }
  if(action==="trusted-apply"){
   const {compilePendingAdditiveMigrations}=await import("./standaloneAdditiveMigrationPolicy");
   const files=v.files as {path:string;content:string}[];
   compilePendingAdditiveMigrations(files,scope.baseline,scope.history);
   const {readTrustedExistingDataApply}=await import("./standaloneTrustedExistingDataApply");
   const evidence=await readTrustedExistingDataApply(prisma,ticket,admin,env);
   need(evidence&&await authorize()&&await readDevelopmentMigrationRun(prisma,scope,admin.fence.applicationSystemId,"queued"));
   const plan=await observeDevelopmentMigrationPlan({scope,admin,database:initial.database,allocationId:scope.allocationId,baseline:scope.baseline,target:scope.history,authorize});
   need(plan.kind===(scope.baseline.length===scope.history.length?"unchanged":"append"));
   await claimDevelopmentMigration(prisma,journalInput);
   await setDevelopmentRuntimeFence(admin.connect,admin.fence,fenceScope,"suspended",scope.authorityFingerprint,claimed);
   need(await running());
   const {applyTrustedAdditiveMigration}=await import("./standaloneTrustedAdditiveApply");
   await applyTrustedAdditiveMigration({...evidence,observation:{...evidence.observation,authorize:running},target:scope.history,files,fenceBinding:scope.authorityFingerprint});
   need(await running());
   await completeDevelopmentMigration(prisma,{...journalInput,authorize:running});
   return {ok:true as const};
  }
  if(action==="complete"){
   need(await running());
   await completeDevelopmentMigration(prisma,{...journalInput,authorize:running});
   return {ok:true as const};
  }
  // The Runner's exact drain is already held. Repeat the real PostgreSQL
  // zero-session + pristine/history check immediately before and after the
  // one-time durable claim, with the queued/running runtime fence active.
  const plan=()=>observeDevelopmentMigrationPlan({scope,admin,database:initial.database,allocationId:scope.allocationId,baseline:scope.baseline,target:scope.history,authorize});
  need(await readDevelopmentMigrationRun(prisma,scope,admin.fence.applicationSystemId,"queued"));
  need((await plan()).kind==="initial");
  await claimDevelopmentMigration(prisma,journalInput);
  await setDevelopmentRuntimeFence(admin.connect,admin.fence,fenceScope,"suspended",scope.authorityFingerprint,claimed);
  need((await plan()).kind==="initial"&&await running());
  const resolver=createStandaloneDatabaseCredentialResolver(prisma);
  return await resolver.withMigrationCredential({scope:databaseScope,fence:admin.fence,resourceId:scope.resourceId,authorize:async(candidate,purpose)=>purpose==="migration"&&isDeepStrictEqual(candidate,databaseScope)&&await running()},async credential=>{
   need(credential.purpose==="migration"&&credential.resourceId===scope.resourceId&&credential.allocationId===scope.allocationId&&credential.clusterSystemId===admin.fence.applicationSystemId&&credential.database===initial.database&&credential.username===initial.migrationRole&&await running());
   return {ok:true as const,bindingFingerprint:ticket.bindingFingerprint,database:credential.database,username:credential.username,password:credential.password,port:initial.port,caPem:initial.caPem,expiresAtMs:ticket.expiresAtMs};
  });
 }catch{return null;}
}
