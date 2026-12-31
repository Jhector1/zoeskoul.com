import "server-only";
import {createHmac,createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,type Prisma,type PrismaClient} from "@zoeskoul/db";
import {createStandaloneDatabaseCredentialResolver,verifyStandaloneDatabaseAdmission,type DatabaseScope,type VerificationDatabaseScope,type StandaloneDatabaseAdminConfiguration} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {canonicalDevelopmentHistory} from "./standaloneDevelopmentMigrationPlan";
import {hasBlockingDevelopmentMigration} from "./standaloneDevelopmentMigrationJournal";
import {observeExistingDevelopmentData,existingDataEvidenceSealMatches,type ExistingDataEvidence} from "./standaloneDevelopmentDataPreservation";
import {configuredCopyTransport,copyExistingDataWithPostgresTools,restoreRetainedExistingDataWithPostgresTools} from "./standaloneExistingDataCopyTransport";
import {configuredRecoveryArchive,preflightRecoveryArchive,locateRecoveryArchive,verifyRecoveryArchive,recoveryArchiveReceiptMatches,type RecoveryArchiveReceipt} from "./standaloneExistingDataRecoveryArchive";
import type {ExpectedMigration} from "./standaloneVerificationMigrationJournal";

const PROVIDER="zoebuild-existing-data-copy-v1",DB_PROVIDER="zoebuild-independent-postgres-v1";
const denied=()=>Error("APP_DATABASE_EXISTING_DATA_COPY_REQUIRED");
function need(ok:unknown):asserts ok{if(!ok)throw denied();}
type Env=Readonly<Record<string,string|undefined>>;
export type ExistingDataCopyPlan=Readonly<{baseline:readonly ExpectedMigration[];target:readonly ExpectedMigration[]}>;
export function parseExistingDataCopyPlan(value:unknown):ExistingDataCopyPlan|null{
 try{
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==2)return null;
  const v=value as Record<string,unknown>,plan=canonicalDevelopmentHistory(v.baseline,v.target);
  return plan.baseline.length>0?plan:null;
 }catch{return null;}
}
/** Infrastructure readiness only; never a grant to copy or migrate a database.
 * Exact ownership, prepared source and execution admission remain mandatory. */
export function existingDataVerificationConfigured(env:Env){
 try{configuredRecoveryArchive(env,"0".repeat(64));configuredCopyTransport(env);}catch{return false;}
 return typeof env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET==="string"&&env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET.length>=32;
}
function evidenceKey(scope:VerificationDatabaseScope,resourceId:string,secret:string){
 return createHmac("sha256",secret).update(JSON.stringify([PROVIDER,scope.ownerId,scope.projectId,scope.sourceVersion,scope.attemptId,scope.snapshotSha256,resourceId])).digest("hex");
}
function recoveryBinding(scope:VerificationDatabaseScope,resourceId:string,allocationId:string,sourceAllocationId:string,evidenceSeal:string){
 return createHash("sha256").update(JSON.stringify(["zoebuild-recovery-copy-v1",scope.ownerId,scope.projectId,scope.sourceVersion,scope.attemptId,scope.snapshotSha256,resourceId,allocationId,sourceAllocationId,evidenceSeal])).digest("hex");
}
function rowWhere(scope:VerificationDatabaseScope,status:"running"|"succeeded"){
 return {id:`copy:${scope.attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"migrate" as const,provider:PROVIDER,status};
}
function meta(scope:VerificationDatabaseScope,resourceId:string,allocationId:string,plan:ExistingDataCopyPlan){return {kind:PROVIDER,ownerId:scope.ownerId,snapshotSha256:scope.snapshotSha256,resourceId,allocationId,plan};}
const json=(value:unknown)=>JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
/** Durable copy evidence is scoped to one immutable verification allocation.
 * The HMAC covers the candidate context and original rows, not business data. */
export async function readExistingDataCopy(client:Pick<PrismaClient,"buildRun">,scope:VerificationDatabaseScope,resourceId:string,allocationId:string,plan:ExistingDataCopyPlan,env:Env){
 if(!existingDataVerificationConfigured(env))return null;
 const row=await client.buildRun.findFirst({where:rowWhere(scope,"succeeded"),select:{meta:true}}),v=row?.meta;
 if(!v||typeof v!=="object"||Array.isArray(v))return null;
 const {evidence,recoveryArchive,...identity}=v;
 if(!isDeepStrictEqual(identity,meta(scope,resourceId,allocationId,plan)))return null;
 const key=evidenceKey(scope,resourceId,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET!);
 if(!existingDataEvidenceSealMatches(evidence,key)||!isDeepStrictEqual(evidence.context,scope)||!isDeepStrictEqual(evidence.baselineHistory,plan.baseline))return null;
 try{
  const recovery=configuredRecoveryArchive(env,recoveryBinding(scope,resourceId,allocationId,evidence.sourceAllocationId,evidence.seal));
  if(!recoveryArchiveReceiptMatches(recovery,recoveryArchive))return null;
  await locateRecoveryArchive(recovery,recoveryArchive);
  return {evidence,key,recovery,recoveryArchive};
 }catch{return null;}
}
function observation(scope:VerificationDatabaseScope,admin:StandaloneDatabaseAdminConfiguration,environment:"development"|"verification",allocationId:string,history:readonly ExpectedMigration[],key:string,authorize:()=>Promise<boolean>){
 return {scope,admin,environment,allocationId,database:deriveAppDatabaseNames(scope.projectId,environment,allocationId).database,history,evidenceKey:key,authorize};
}
async function assertEmptyCopyDatabase(admin:StandaloneDatabaseAdminConfiguration,database:string){
 await admin.connect(database,async s=>{
  const {rows}=await s.query(`SELECT current_database() AS db, system_identifier::text AS sid, NOT pg_is_in_recovery() AS writable, current_user=session_user AS direct, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin, NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public') AND NOT EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public') AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS empty FROM pg_control_system()`);
  need(rows.length===1&&rows[0]?.db===database&&rows[0]?.sid===admin.fence.applicationSystemId&&rows[0]?.writable===true&&rows[0]?.direct===true&&rows[0]?.admin===true&&rows[0]?.empty===true);
 });
}
/** Called only by the owned prepared-draft bridge, before Runner dispatch.
 * Original development DB is read-only; the candidate is the sole write target.
 * Snapshot equivalence is not a continuous live-development writer fence. */
export async function prepareExistingDataVerificationCopy(input:Readonly<{client:PrismaClient;credentialClient?:PrismaClient;scope:VerificationDatabaseScope;resourceId:string;admin:StandaloneDatabaseAdminConfiguration;plan:ExistingDataCopyPlan;authorize:()=>Promise<boolean>;env:Env}>){
 const {client,scope,resourceId,admin,env}=input,plan=parseExistingDataCopyPlan(input.plan);
 need(plan&&existingDataVerificationConfigured(env)&&await input.authorize());
 await preflightRecoveryArchive(configuredRecoveryArchive(env,"0".repeat(64)));
 const transport=configuredCopyTransport(env),key=evidenceKey(scope,resourceId,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET!);
 const dev:DatabaseScope={ownerId:scope.ownerId,projectId:scope.projectId,sourceVersion:scope.sourceVersion};
 const read=async(environment:"development"|"verification")=>{
  const rows=await client.buildResource.findMany({where:{buildProjectId:scope.projectId,type:"database",provider:DB_PROVIDER,config:{path:["environment"],equals:environment},...(environment==="verification"?{AND:[{config:{path:["attemptId"],equals:scope.attemptId}}]}:{})},select:{id:true,status:true,providerRef:true,config:true,secretRef:true}});
  const r=rows[0],c=r?.config;need(rows.length===1&&r?.status==="ready"&&typeof r.providerRef==="string"&&/^[a-f0-9]{32}$/.test(r.providerRef)&&c&&typeof c==="object"&&!Array.isArray(c)&&c.schemaVersion===1&&c.environment===environment&&c.ownerId===scope.ownerId&&c.clusterSystemId===admin.fence.applicationSystemId&&c.allocationId===r.providerRef&&c.database===deriveAppDatabaseNames(scope.projectId,environment,r.providerRef).database&&typeof r.secretRef==="string"&&typeof c.migrationSecretRef==="string"&&r.secretRef!==c.migrationSecretRef);
  if(environment==="verification")need(r.id===resourceId&&c.attemptId===scope.attemptId&&c.snapshotSha256===scope.snapshotSha256&&c.sourceVersion===scope.sourceVersion&&typeof c.expiresAtMs==="number"&&c.expiresAtMs>Date.now()&&isDeepStrictEqual(parseExistingDataCopyPlan(c.existingDataVerification),plan));
  return {...r,allocationId:r.providerRef,database:c.database as string};
 };
 const source=await read("development"),target=await read("verification");
 const authorize=async()=>{try{return existingDataVerificationConfigured(env)&&key===evidenceKey(scope,resourceId,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET!)&&await input.authorize()&&!await hasBlockingDevelopmentMigration(client,scope.projectId,scope.sourceVersion)&&isDeepStrictEqual(source,await read("development"))&&isDeepStrictEqual(target,await read("verification"));}catch{return false;}};
 need(source.database!==target.database&&source.allocationId!==target.allocationId&&await authorize());
 const identity=meta(scope,resourceId,target.allocationId,plan);
 // Unique insert consumes the copy attempt before any external operation.
 // Any interrupted copy stays running and cannot be dispatched or replayed.
 await client.buildRun.create({data:{...rowWhere(scope,"running"),meta:json(identity),startedAt:new Date(),summary:"Existing-data verification copy in progress"},select:{id:true}});
 const sourceObservation=observation(scope,admin,"development",source.allocationId,plan.baseline,key,authorize);
 const baseline=await observeExistingDevelopmentData(sourceObservation);
 await assertEmptyCopyDatabase(admin,target.database);
 const recovery=configuredRecoveryArchive(env,recoveryBinding(scope,resourceId,target.allocationId,source.allocationId,baseline.seal));
 // Persist the baseline and archive identity before pg_dump. A crash may
 // leave a partial archive, but its exact attempt is still reconcilable.
 const pending={...identity,evidence:baseline,recoveryBinding:recovery.binding};
 const staged=await client.buildRun.updateMany({where:{...rowWhere(scope,"running"),meta:{equals:json(identity)}},data:{meta:json(pending),summary:"Existing-data recovery archive pending"}});
 need(staged.count===1&&await authorize());
 const resolver=createStandaloneDatabaseCredentialResolver(input.credentialClient??client);
 const recoveryArchive:RecoveryArchiveReceipt=await resolver.withMigrationCredential({scope:dev,fence:admin.fence,resourceId:source.id,authorize:async(s,p)=>p==="migration"&&isDeepStrictEqual(s,dev)&&await authorize()},a=>
  resolver.withMigrationCredential({scope,fence:admin.fence,resourceId:target.id,authorize:async(s,p)=>p==="migration"&&isDeepStrictEqual(s,scope)&&await authorize()},async b=>{
   need(a.allocationId===source.allocationId&&b.allocationId===target.allocationId&&a.database===source.database&&b.database===target.database);
   return copyExistingDataWithPostgresTools(transport,a,b,authorize,recovery);
  }));
 await observeExistingDevelopmentData(observation(scope,admin,"verification",target.allocationId,plan.baseline,key,authorize),baseline);
 await observeExistingDevelopmentData(sourceObservation,baseline);
 need(await authorize());
 const changed=await client.buildRun.updateMany({where:{...rowWhere(scope,"running"),meta:{equals:json(pending)}},data:{status:"succeeded",completedAt:new Date(),meta:json({...identity,evidence:baseline,recoveryArchive}),summary:"Existing-data verification copy matched source"}});
 need(changed.count===1&&await authorize());
}
type CopiedDataPreservationInput=Readonly<{client:Pick<PrismaClient,"buildRun">;scope:VerificationDatabaseScope;resourceId:string;allocationId:string;admin:StandaloneDatabaseAdminConfiguration;plan:ExistingDataCopyPlan;env:Env;authorize:()=>Promise<boolean>}>;
async function assertCopiedDataPreserved(input:CopiedDataPreservationInput,stage:"baseline"|"target"){
 const {client,scope,resourceId,allocationId,admin,plan,env,authorize}=input;
 const copy=await readExistingDataCopy(client,scope,resourceId,allocationId,plan,env);need(copy&&copy.evidence.clusterSystemId===admin.fence.applicationSystemId&&await authorize());
 await verifyRecoveryArchive(copy.recovery,copy.recoveryArchive,authorize);
 await observeExistingDevelopmentData(observation(scope,admin,"verification",allocationId,plan[stage],copy.key,authorize),copy.evidence);
 need(await authorize());
}
/** An authenticated completed copy may precede the FIRST migration admission.
 * Re-observe the isolated baseline; never reinterpret a partial copy as ready. */
export function assertCopiedBaselinePreserved(input:CopiedDataPreservationInput){return assertCopiedDataPreserved(input,"baseline");}
/** Must complete before the ordinary migration journal is marked succeeded. */
export function assertCopiedMigrationPreserved(input:CopiedDataPreservationInput){return assertCopiedDataPreserved(input,"target");}

/** Internal recovery into a distinct, already provisioned verification database.
 * This does NOT authorize live development DDL, replace the active allocation,
 * or issue a migration/runtime grant. An interrupted restore remains running;
 * it may only be reconciled/retired, never blindly replayed. The caller must
 * hold fresh ownership/operation authorization for the separate recovery scope.
 * No original database credential is resolved and no original data is read. */
export async function restoreExistingDataRecoveryCandidate(input:Readonly<{
 client:PrismaClient;scope:VerificationDatabaseScope;resourceId:string;allocationId:string;
 recoveryScope:VerificationDatabaseScope;recoveryResourceId:string;admin:StandaloneDatabaseAdminConfiguration;
 plan:ExistingDataCopyPlan;env:Env;authorize:()=>Promise<boolean>;
}>){
 const {client,scope,resourceId,allocationId,recoveryScope,recoveryResourceId,admin,env}=input;
 const plan=parseExistingDataCopyPlan(input.plan);
 const pilotScope=`${scope.projectId}:${scope.sourceVersion}:${scope.attemptId}:${scope.snapshotSha256}:${recoveryScope.attemptId}`;
 const enabled=()=>existingDataVerificationConfigured(env)&&env.ZOEBUILD_APP_DB_EXISTING_DATA_RECOVERY_SCOPE===pilotScope;
 need(plan&&enabled()&&recoveryScope.ownerId===scope.ownerId&&recoveryScope.projectId===scope.projectId&&recoveryScope.sourceVersion===scope.sourceVersion&&recoveryScope.snapshotSha256===scope.snapshotSha256&&recoveryScope.attemptId!==scope.attemptId&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(recoveryScope.attemptId)&&recoveryResourceId!==resourceId&&await input.authorize());
 const copy=await readExistingDataCopy(client,scope,resourceId,allocationId,plan,env);
 need(copy&&copy.evidence.clusterSystemId===admin.fence.applicationSystemId);
 const readTarget=async()=>{
  const rows=await client.buildResource.findMany({where:{buildProjectId:scope.projectId,type:"database",provider:DB_PROVIDER,config:{path:["environment"],equals:"verification"},AND:[{config:{path:["attemptId"],equals:recoveryScope.attemptId}}]},select:{id:true,status:true,providerRef:true,config:true,secretRef:true}});
  const r=rows[0],c=r?.config;
  need(rows.length===1&&r?.id===recoveryResourceId&&r.status==="ready"&&typeof r.providerRef==="string"&&/^[a-f0-9]{32}$/.test(r.providerRef)&&r.providerRef!==allocationId&&r.providerRef!==copy.evidence.sourceAllocationId&&c&&typeof c==="object"&&!Array.isArray(c)&&c.schemaVersion===1&&c.environment==="verification"&&c.ownerId===scope.ownerId&&c.clusterSystemId===admin.fence.applicationSystemId&&c.allocationId===r.providerRef&&c.database===deriveAppDatabaseNames(scope.projectId,"verification",r.providerRef).database&&c.attemptId===recoveryScope.attemptId&&c.sourceVersion===scope.sourceVersion&&c.snapshotSha256===scope.snapshotSha256&&typeof c.expiresAtMs==="number"&&c.expiresAtMs>Date.now()&&isDeepStrictEqual(parseExistingDataCopyPlan(c.existingDataVerification),plan)&&typeof r.secretRef==="string"&&typeof c.migrationSecretRef==="string"&&r.secretRef!==c.migrationSecretRef);
  return {...r,allocationId:r.providerRef,database:c.database as string};
 };
 await verifyStandaloneDatabaseAdmission(client,admin);
 const target=await readTarget();
 const authorize=async()=>{try{
  if(!enabled()||!await input.authorize()||!isDeepStrictEqual(target,await readTarget()))return false;
  const current=await readExistingDataCopy(client,scope,resourceId,allocationId,plan,env);
  return !!current&&current.evidence.seal===copy.evidence.seal&&current.recoveryArchive.seal===copy.recoveryArchive.seal&&current.key===copy.key;
 }catch{return false;}};
 need(await authorize());
 const where={id:`copy:${recoveryScope.attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operation:"migrate" as const,provider:"zoebuild-existing-data-restore-v1",status:"running" as const};
 const identity={kind:where.provider,ownerId:scope.ownerId,sourceAttemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,resourceId:target.id,allocationId:target.allocationId,sourceAllocationId:copy.evidence.sourceAllocationId,copiedAllocationId:allocationId,sourceResourceId:resourceId,clusterSystemId:copy.evidence.clusterSystemId,evidenceSeal:copy.evidence.seal,recoveryArchiveSeal:copy.recoveryArchive.seal};
 // Consume the same unique copy-run ID as ordinary candidate preparation.
 // Its distinct provider prevents normal migration/runtime admission.
 // Unique create, not upsert: a retry must never merge data into a partially
 // restored target or replace the original recovery artifact.
 await client.buildRun.create({data:{...where,meta:json(identity),startedAt:new Date(),summary:"Independent recovery restore in progress"},select:{id:true}});
 const claimed=async()=>await authorize()&&!!await client.buildRun.findFirst({where:{...where,meta:{equals:json(identity)}},select:{id:true}});
 need(await claimed());await assertEmptyCopyDatabase(admin,target.database);
 const resolver=createStandaloneDatabaseCredentialResolver(client);
 await resolver.withMigrationCredential({scope:recoveryScope,fence:admin.fence,resourceId:target.id,authorize:async(s,p)=>p==="migration"&&isDeepStrictEqual(s,recoveryScope)&&await claimed()},async credential=>{
  need(credential.allocationId===target.allocationId&&credential.database===target.database&&await claimed());
  await restoreRetainedExistingDataWithPostgresTools(configuredCopyTransport(env),{projectId:scope.projectId,sourceAllocationId:copy.evidence.sourceAllocationId,copiedAllocationId:allocationId,clusterSystemId:copy.evidence.clusterSystemId},credential,claimed,copy.recovery,copy.recoveryArchive);
 });
 // Use the ORIGINAL evidence context/key; target has a distinct attempt and
 // allocation. The preserved history is the pre-migration baseline only.
 await observeExistingDevelopmentData(observation(scope,admin,"verification",target.allocationId,plan.baseline,copy.key,claimed),copy.evidence);
 need(await claimed());
 const changed=await client.buildRun.updateMany({where:{...where,meta:{equals:json(identity)}},data:{status:"succeeded",completedAt:new Date(),summary:"Independent recovery restore verified"}});
 need(changed.count===1&&await authorize());
}
