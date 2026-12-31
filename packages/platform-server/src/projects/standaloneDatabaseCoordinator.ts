import { deriveAppDatabaseNames, retireIndependentVerificationDatabase, createStandalonePostgresAdminConnect, type AdminConnect, type AdminSession, type Prisma, type PrismaClient, type DatabasePlan, type ClusterFence } from "@zoeskoul/db";
import { createBuildSecretStore } from "../security/buildSecretStore";
import { ensureDevelopmentDatabase, ensureVerificationDatabase, isVerificationDatabaseScope, isProductionDatabaseScope, DatabaseLifecycleFault, type DatabaseJournal, type DatabaseScope, type VerificationDatabaseScope, type JournalEntry } from "./standaloneDatabaseLifecycle";
export { ensureDevelopmentDatabase, ensureVerificationDatabase, ensureProductionDatabase, DatabaseLifecycleFault, type DatabaseScope, type VerificationDatabaseScope, type ProductionDatabaseScope } from "./standaloneDatabaseLifecycle";
import {isBuilderV1LocalTestDatabase} from "../billing/platformBuilderFreePolicy";

const PROVIDER = "zoebuild-independent-postgres-v1";
const MIGRATION = "20261204200000_zoebuild_independent_database_journal";
const VERIFICATION_MIGRATION = "20261205010000_zoebuild_verification_database_journal";
const PRODUCTION_MIGRATION = "20261211223000_zoebuild_production_database_journal";
const VERIFICATION_TTL_MS = 30 * 60 * 1000;
function scopeEnvironment(scope:DatabaseScope):"development"|"verification"|"production" {
  if ("environment" in scope) {
    requireThat(isProductionDatabaseScope(scope),"APP_DATABASE_SCOPE_INVALID");
    return "production";
  }
  if (!("attemptId" in scope) && !("snapshotSha256" in scope)) return "development";
  requireThat(isVerificationDatabaseScope(scope),"APP_DATABASE_SCOPE_INVALID");
  return "verification";
}
function allocationWhere(scope:DatabaseScope):Prisma.BuildResourceWhereInput {
  const environment=scopeEnvironment(scope);
  return {buildProjectId:scope.projectId,type:"database",provider:PROVIDER,
    config:{path:["environment"],equals:environment},
    ...(isVerificationDatabaseScope(scope)?{AND:[{config:{path:["attemptId"],equals:scope.attemptId}}]}:{})};
}
function verifyAttempt(config:Record<string,unknown>,scope:DatabaseScope,allowExpired=false) {
  if (!isVerificationDatabaseScope(scope)) return;
  requireThat(config.attemptId===scope.attemptId&&config.snapshotSha256===scope.snapshotSha256&&config.sourceVersion===scope.sourceVersion&&typeof config.expiresAtMs==="number"&&Number.isSafeInteger(config.expiresAtMs)&&(allowExpired||config.expiresAtMs>Date.now()),"APP_DATABASE_VERIFICATION_SCOPE_STALE");
}
function requireThat(ok: unknown, code: string): asserts ok { if (!ok) throw new DatabaseLifecycleFault(code); }

/** Short platform transaction, no external calls. Both project rows are locked
 * before reading/inserting the allocation or vault refs. Database-side guards
 * protect the journal from cascade deletion and owner changes after commit. */
type CommittedDatabaseSelection=Readonly<{operationId:string;deploymentId:string;generation:string;activationToken:string}>;
// Only used for the private worker's non-secret production binding lookup.
export type HostingProductionBindingAdmission=Readonly<{ticket:string;operationId:string;snapshotSha256:string;expectedGeneration:string}>;
async function lockedScope(tx: Prisma.TransactionClient, scope: DatabaseScope, fence: ClusterFence, retiring=false, committed?:CommittedDatabaseSelection, hosting?:HostingProductionBindingAdmission & {resourceId:string}) {
  requireThat(/^[0-9]{1,20}$/.test(fence.applicationSystemId)&&/^[0-9]{1,20}$/.test(fence.platformSystemId)&&fence.applicationSystemId!==fence.platformSystemId&&fence.maintenanceDatabase==="postgres","APP_DATABASE_CLUSTER_FENCE_REQUIRED");
  requireThat(!retiring||isVerificationDatabaseScope(scope),"APP_DATABASE_SCOPE_INVALID");
  const [guard] = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name=${MIGRATION} AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AND (SELECT system_identifier::text=${fence.platformSystemId} FROM pg_control_system()) AND NOT pg_is_in_recovery() AS ok`;
  requireThat(guard?.ok === true, "APP_DATABASE_JOURNAL_GUARD_REQUIRED");
  if(scopeEnvironment(scope)==="verification"){
    const [v]=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name=${VERIFICATION_MIGRATION} AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok`;
    requireThat(v?.ok===true,"APP_DATABASE_VERIFICATION_JOURNAL_REQUIRED");
  }
  if(scopeEnvironment(scope)==="production"){
    const [v]=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name=${PRODUCTION_MIGRATION} AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok`;
    requireThat(v?.ok===true,"APP_DATABASE_PRODUCTION_JOURNAL_REQUIRED");
  }
  // Only the committed browser handoff may use a published revision instead
  // of the current editor revision. Lock and verify the exact active selection;
  // never admit a pending publication, rollback or unpublish.
  if(committed)requireThat(!retiring&&isProductionDatabaseScope(scope),"APP_DATABASE_SCOPE_INVALID");
  if(hosting){
    requireThat(!retiring&&!committed&&isProductionDatabaseScope(scope),"APP_DATABASE_SCOPE_INVALID");
    const result=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT public.hosting_lock_production_binding(${hosting.ticket}::uuid,${scope.ownerId}::text,${scope.projectId}::text,${scope.sourceVersion}::integer,${hosting.operationId}::text,${hosting.snapshotSha256}::text,${hosting.expectedGeneration}::text,${hosting.resourceId}::text,${fence.platformSystemId}::text,${fence.applicationSystemId}::text) AS ok`;
    requireThat(result.length===1&&result[0]?.ok===true,"APP_DATABASE_SCOPE_STALE");
  }else{
  const rows = committed ? await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" JOIN "BuildHostedActivation" a ON a."buildProjectId"=b.id JOIN "BuildHostedPublicationOperation" o ON o."buildProjectId"=b.id AND o.id=${committed.operationId} JOIN "BuildDeployment" d ON d."buildProjectId"=b.id AND d.id=a."deploymentId" WHERE b.id=${scope.projectId} AND c."ownerId"=${scope.ownerId} AND c.visibility='private' AND c."scopeKind"='personal' AND c."archivedAt" IS NULL AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' AND a.generation::text=${committed.generation} AND a."deploymentId"=${committed.deploymentId} AND a."activationToken"=${committed.activationToken} AND o."requestedByOwnerId"=c."ownerId" AND o.action IN ('publish','rollback') AND o."completedAt" IS NOT NULL AND o."supersededBy" IS NULL AND o."expectedGeneration"+1=a.generation AND o."activationToken"=a."activationToken" AND o."targetDeploymentId"=d.id AND o."targetSourceVersion"=d."sourceVersion" AND d."sourceVersion"=${scope.sourceVersion} AND d.environment='production' AND d.status='ready' AND NOT EXISTS(SELECT 1 FROM "BuildHostedPublicationOperation" pending WHERE pending."buildProjectId"=b.id AND pending."completedAt" IS NULL AND pending."supersededBy" IS NULL) FOR UPDATE OF b,c,a` : retiring ? await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${scope.projectId} AND c."ownerId"=${scope.ownerId} AND b."stackId"='tanstack-start-v1' FOR UPDATE OF b,c` : await tx.$queryRaw<Array<{ id: string }>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${scope.projectId} AND c."ownerId"=${scope.ownerId} AND c."currentVersion"=${scope.sourceVersion} AND c."archivedAt" IS NULL AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' FOR UPDATE OF b,c`;
  requireThat(rows.length === 1, "APP_DATABASE_SCOPE_STALE");
  }
  if(scopeEnvironment(scope)==="production"){
    const [saved]=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT EXISTS(SELECT 1 FROM "BuildProject" b JOIN "CodeProjectRevision" v ON v."projectId"=b."codeProjectId" WHERE b.id=${scope.projectId} AND v.version=${scope.sourceVersion}) AS ok`;
    requireThat(saved?.ok===true,"APP_DATABASE_SCOPE_STALE");
  }
  if(!retiring&&scope.sourceVersion===0){
    const [initial]=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT EXISTS(SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" JOIN "BuildRun" r ON r."buildProjectId"=b.id JOIN "ZoeBuildAgentCheckpoint" d ON d."buildProjectId"=b.id AND d."userId"=c."ownerId" AND d."operationId"=r.meta->>'operationId'
      WHERE b.id=${scope.projectId} AND b.status='draft' AND c."ownerId"=${scope.ownerId} AND c."currentVersion"=0 AND c.visibility='private' AND c."scopeKind"='personal' AND c."shareToken" IS NULL AND c."creationRequestKey" ~ '^zb:initial:v1:[0-9a-f-]{36}$'
      AND NOT EXISTS(SELECT 1 FROM "CodeProjectRevision" v WHERE v."projectId"=c.id)
      AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'userId'=c."ownerId" AND r.meta->>'sourceVersion'='0' AND r.meta->>'operationId'=('zb:edit:'||b.id||':'||substring(c."creationRequestKey" from 15))
      AND d."sourceVersion"=0 AND d.phase='working' AND d."commitOutcome" IS NULL) AS ok`;
    requireThat(initial?.ok===true,"APP_DATABASE_SCOPE_STALE");
  }
}
function entry(row: { id: string; status: string; config: Prisma.JsonValue | null; secretRef: string | null; providerRef: string | null }, scope: DatabaseScope, fence: ClusterFence): JournalEntry {
  const c = row.config;
  requireThat(c && typeof c === "object" && !Array.isArray(c) && c.schemaVersion === 1 && c.environment === scopeEnvironment(scope) && c.ownerId === scope.ownerId && c.clusterSystemId === fence.applicationSystemId && typeof c.allocationId === "string" && /^[a-f0-9]{32}$/.test(c.allocationId) && typeof c.migrationSecretRef === "string" && c.migrationSecretRef.startsWith("zoebuild-secret:v1:") && row.secretRef?.startsWith("zoebuild-secret:v1:") && row.secretRef !== c.migrationSecretRef && row.providerRef === c.allocationId && (row.status === "provisioning" || row.status === "ready"), "APP_DATABASE_RECONCILIATION_REQUIRED");
  verifyAttempt(c as Record<string,unknown>,scope);
  requireThat(c.database===deriveAppDatabaseNames(scope.projectId,scopeEnvironment(scope),c.allocationId).database,"APP_DATABASE_BINDING_INVALID");
  return { resourceId: row.id, allocationId: c.allocationId, state: row.status };
}

/** Server-owned journal; not an API endpoint. The application cluster admin
 * connector and capability admission are supplied only by a trusted caller.
 * Neither the migration secret nor runtime secret is returned by this service. */
export type VerificationCopyAdmission=Readonly<{scope:VerificationDatabaseScope;baseline:readonly Readonly<{name:string;checksum:string}>[];target:readonly Readonly<{name:string;checksum:string}>[];publicationOperationId?:string}>;
export type SyntheticBrowserDebugAdmission=Readonly<{scope:VerificationDatabaseScope;parentAttemptId:string;executionId:string;checkpointSha256:string;operationId:string}>;
export function createStandaloneDatabaseJournal(client: PrismaClient, masterKey?: Uint8Array, existingData?:VerificationCopyAdmission, syntheticDebug?:SyntheticBrowserDebugAdmission): DatabaseJournal {
  // Persist the copy requirement at allocation insertion, never mutate the
  // immutable resource afterwards. Only an exact verification attempt may use it.
  const copy=existingData?structuredClone(existingData):undefined;
  const debug=syntheticDebug?structuredClone(syntheticDebug):undefined;
  if(debug)requireThat(!copy&&isVerificationDatabaseScope(debug.scope)&&debug.parentAttemptId!==debug.scope.attemptId&&/^[0-9a-f-]{36}$/.test(debug.parentAttemptId)&&/^[0-9a-f-]{36}$/.test(debug.executionId)&&/^[a-f0-9]{64}$/.test(debug.checkpointSha256)&&debug.operationId.startsWith(`zb:edit:${debug.scope.projectId}:`),"APP_DATABASE_SCOPE_INVALID");
  if(copy){
    if(copy.publicationOperationId!==undefined)requireThat(copy.scope.sourceVersion>0&&copy.publicationOperationId===copy.scope.attemptId&&copy.baseline.length===copy.target.length,"APP_DATABASE_SCOPE_INVALID");
    requireThat(isVerificationDatabaseScope(copy.scope)&&copy.baseline.length>0&&copy.baseline.length<=copy.target.length&&copy.target.every((m,i)=>/^[A-Za-z0-9_-]{1,255}$/.test(m.name)&&/^[a-f0-9]{64}$/.test(m.checksum)&&(i===0||copy.target[i-1]!.name<m.name))&&copy.baseline.every((m,i)=>m.name===copy.target[i]?.name&&m.checksum===copy.target[i]?.checksum),"APP_DATABASE_SCOPE_INVALID");
  }
  return {
    async begin(scope: DatabaseScope, plan: DatabasePlan, fence: ClusterFence) {
      requireThat(plan.projectId === scope.projectId && plan.environment === scopeEnvironment(scope), "APP_DATABASE_SCOPE_INVALID");
      if(debug)requireThat(isVerificationDatabaseScope(scope)&&scope.ownerId===debug.scope.ownerId&&scope.projectId===debug.scope.projectId&&scope.sourceVersion===debug.scope.sourceVersion&&scope.attemptId===debug.scope.attemptId&&scope.snapshotSha256===debug.scope.snapshotSha256,"APP_DATABASE_SCOPE_INVALID");
      if(copy)requireThat(isVerificationDatabaseScope(scope)&&scope.ownerId===copy.scope.ownerId&&scope.projectId===copy.scope.projectId&&scope.sourceVersion===copy.scope.sourceVersion&&scope.attemptId===copy.scope.attemptId&&scope.snapshotSha256===copy.scope.snapshotSha256,"APP_DATABASE_SCOPE_INVALID");
      return client.$transaction(async tx => {
        await lockedScope(tx, scope, fence);
        const rows = await tx.buildResource.findMany({ where: allocationWhere(scope), select: { id: true, status: true, config: true, secretRef: true, providerRef: true } });
        requireThat(rows.length <= 1, "APP_DATABASE_RECONCILIATION_REQUIRED");
        if (rows[0]) return { created: false, entry: entry(rows[0], scope, fence) };
        const vault = createBuildSecretStore({ prisma: tx, masterKey });
        const common = { schemaVersion: 1, clusterSystemId: fence.applicationSystemId, allocationId: plan.allocationId, database: plan.database, environment: plan.environment } as const;
        const runtime = await vault.put({ buildProjectId: scope.projectId, value: { ...common, purpose: "runtime", username: plan.runtimeRole, password: plan.runtimePassword } });
        const migration = await vault.put({ buildProjectId: scope.projectId, value: { ...common, purpose: "migration", username: plan.migrationRole, password: plan.migrationPassword } });
        const row = await tx.buildResource.create({ data: { buildProjectId: scope.projectId, type: "database", provider: PROVIDER, providerRef: plan.allocationId, status: "provisioning", secretRef: runtime.secretRef, config: { ...common, ownerId: scope.ownerId, migrationSecretRef: migration.secretRef, ...(isVerificationDatabaseScope(scope)?{attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,sourceVersion:scope.sourceVersion,expiresAtMs:Date.now()+VERIFICATION_TTL_MS,...(copy?{existingDataVerification:{baseline:copy.baseline.map(m=>({...m})),target:copy.target.map(m=>({...m}))},...(copy.publicationOperationId?{publicationOperationId:copy.publicationOperationId}:{})}:{}),...(debug?{syntheticBrowserDebug:{parentAttemptId:debug.parentAttemptId,executionId:debug.executionId,checkpointSha256:debug.checkpointSha256,operationId:debug.operationId}}:{})}:{}) } }, select: { id: true, status: true, config: true, secretRef: true, providerRef: true } });
        return { created: true, entry: entry(row, scope, fence) };
      });
    },
    async finish(scope: DatabaseScope, expected: JournalEntry, fence: ClusterFence) {
      await client.$transaction(async tx => {
        await lockedScope(tx, scope, fence);
        const row = await tx.buildResource.findFirst({ where: { ...allocationWhere(scope), id: expected.resourceId }, select: { id: true, status: true, config: true, secretRef: true, providerRef: true } });
        requireThat(row, "APP_DATABASE_RECONCILIATION_REQUIRED");
        const found = entry(row, scope, fence);
        requireThat(found.allocationId === expected.allocationId && found.state === "provisioning", "APP_DATABASE_RECONCILIATION_REQUIRED");
        const result = await tx.buildResource.updateMany({ where: { id: found.resourceId, buildProjectId: scope.projectId, provider: PROVIDER, providerRef: found.allocationId, status: "provisioning" }, data: { status: "ready" } });
        requireThat(result.count === 1, "APP_DATABASE_RECONCILIATION_REQUIRED");
      });
    },
  };
}

/** Read only the canonical production allocation binding. Reuse the journal's
 * locked scope and immutable entry validation; do not open either vault secret. */
export async function readOwnedProductionDatabaseBinding(client:PrismaClient,scope:import("./standaloneDatabaseLifecycle").ProductionDatabaseScope,fence:ClusterFence,resourceId:string,hosting?:HostingProductionBindingAdmission){
  requireThat(isProductionDatabaseScope(scope)&&typeof resourceId==="string"&&resourceId.length>0,"APP_DATABASE_SCOPE_INVALID");
  return client.$transaction(async tx=>{
    await lockedScope(tx,scope,fence,false,undefined,hosting?{...hosting,resourceId}:undefined);
    const rows=await tx.buildResource.findMany({where:allocationWhere(scope),select:{id:true,status:true,config:true,secretRef:true,providerRef:true}});
    requireThat(rows.length===1&&rows[0]?.id===resourceId,"APP_DATABASE_BINDING_UNAVAILABLE");
    const found=entry(rows[0]!,scope,fence);
    requireThat(found.state==="ready","APP_DATABASE_RECONCILIATION_REQUIRED");
    return {resourceId:found.resourceId,allocationId:found.allocationId,database:deriveAppDatabaseNames(scope.projectId,"production",found.allocationId).database,clusterSystemId:fence.applicationSystemId};
  });
}

/** Private server-side handoff; never serialize into a chat, a source file, a
 * generic job request or a public API. The future isolated runtime and migration
 * executors must separately attest their transport, lifetime and network policy.
 * Production runtime handoff is separately scoped; generic development and
 * verification credential callers cannot read production vault entries. */
export type DevelopmentDatabaseCredential = Readonly<{
  resourceId: string; allocationId: string; clusterSystemId: string;
  database: string; username: string; password: string;
  purpose: "runtime" | "migration";
}>;
type CredentialRequest = Readonly<{
  scope: DatabaseScope; fence: ClusterFence; resourceId: string;
  authorize(scope: DatabaseScope, purpose: "runtime" | "migration"): Promise<boolean>;
}>;

/** Resolve exactly one role from the existing encrypted vault. No new secret,
 * external DDL or allocation. Fresh ownership/source and capability checks on
 * every handoff; do not cache these credentials across execution attempts.
 * Authorization callbacks and consumers are trusted server code, not model input. */
export function createStandaloneDatabaseCredentialResolver(client: PrismaClient, masterKey?: Uint8Array) {
  async function withCredential<T>(input: CredentialRequest, purpose: "runtime" | "migration", consume: (credential: DevelopmentDatabaseCredential) => Promise<T>, productionAllocation?:string, committedSelection?:CommittedDatabaseSelection): Promise<T> {
    const {resourceId, authorize} = input;
    const scope=Object.freeze({...input.scope}),fence=Object.freeze({...input.fence});
    const committed=committedSelection&&Object.freeze({...committedSelection});
    try {
      if(productionAllocation!==undefined){
        requireThat(isProductionDatabaseScope(scope)&&purpose==="runtime"&&/^[a-f0-9]{32}$/.test(productionAllocation),"APP_DATABASE_SCOPE_INVALID");
      }else requireThat(!("environment" in scope),"APP_DATABASE_HOSTED_CREDENTIALS_NOT_READY");
      requireThat(/^[A-Za-z0-9_-]{4,128}$/.test(scope.projectId) && !!scope.ownerId && scope.ownerId.length <= 128 && Number.isSafeInteger(scope.sourceVersion) && (scope.sourceVersion > 0 || scope.sourceVersion===0&&(isVerificationDatabaseScope(scope)||purpose==="migration")) && /^[A-Za-z0-9_-]{4,128}$/.test(resourceId), "APP_DATABASE_SCOPE_INVALID");
      requireThat(/^[0-9]{1,20}$/.test(fence.applicationSystemId) && /^[0-9]{1,20}$/.test(fence.platformSystemId) && fence.applicationSystemId !== fence.platformSystemId && fence.maintenanceDatabase === "postgres", "APP_DATABASE_CLUSTER_FENCE_REQUIRED");
      requireThat(await authorize(scope, purpose) === true, "APP_DATABASE_ADMISSION_DENIED");
      const credential = await client.$transaction(async tx => {
        await lockedScope(tx, scope, fence,false,committed);
        const rows = await tx.buildResource.findMany({where:allocationWhere(scope),select:{id:true,status:true,config:true,secretRef:true,providerRef:true}});
        requireThat(rows.length === 1 && rows[0]?.id === resourceId, "APP_DATABASE_BINDING_UNAVAILABLE");
        const row = rows[0]!;
        const found = entry(row, scope, fence);
        requireThat(found.state === "ready", "APP_DATABASE_RECONCILIATION_REQUIRED");
        requireThat(productionAllocation===undefined||found.allocationId===productionAllocation,"APP_DATABASE_BINDING_UNAVAILABLE");
        const c = row.config as Record<string, unknown>;
        const names = deriveAppDatabaseNames(scope.projectId, scopeEnvironment(scope), found.allocationId);
        requireThat(c.database === names.database, "APP_DATABASE_BINDING_INVALID");
        const secretRef = purpose === "runtime" ? row.secretRef! : c.migrationSecretRef as string;
        const secret = await createBuildSecretStore({prisma:tx,masterKey}).read({buildProjectId:scope.projectId,secretRef});
        requireThat(secret && typeof secret === "object" && !Array.isArray(secret), "APP_DATABASE_BINDING_INVALID");
        const v = secret as Record<string, unknown>;
        const username = purpose === "runtime" ? names.runtimeRole : names.migrationRole;
        requireThat(v.schemaVersion === 1 && v.environment === scopeEnvironment(scope) && v.clusterSystemId === fence.applicationSystemId && v.allocationId === found.allocationId && v.database === names.database && v.purpose === purpose && v.username === username && typeof v.password === "string" && /^[a-f0-9]{64}$/.test(v.password), "APP_DATABASE_BINDING_INVALID");
        return Object.freeze({resourceId,allocationId:found.allocationId,clusterSystemId:fence.applicationSystemId,database:names.database,username,password:v.password,purpose});
      });
      requireThat(await authorize(scope, purpose) === true, "APP_DATABASE_ADMISSION_DENIED");
      // Recheck the revision after potentially asynchronous entitlement checks.
      await client.$transaction(async tx => { await lockedScope(tx,scope,fence,false,committed);
        const row=await tx.buildResource.findFirst({where:{...allocationWhere(scope),id:resourceId},select:{id:true,status:true,config:true,secretRef:true,providerRef:true}});
        requireThat(row,"APP_DATABASE_BINDING_UNAVAILABLE");
        const current=entry(row,scope,fence);
        requireThat(current.state==="ready"&&current.allocationId===credential.allocationId,"APP_DATABASE_BINDING_UNAVAILABLE");
      });
      if(productionAllocation!==undefined)requireThat(await authorize(scope,purpose)===true,"APP_DATABASE_ADMISSION_DENIED");
      // The consumer is responsible for terminating the execution on subsequent
      // revocation; this is not a live lease or proof of network isolation.
      try { return await consume(credential); }
      catch { throw new DatabaseLifecycleFault("APP_DATABASE_EXECUTOR_UNAVAILABLE"); }
    } catch(error) {
      if(error instanceof DatabaseLifecycleFault) throw error;
      throw new DatabaseLifecycleFault("APP_DATABASE_BINDING_UNAVAILABLE");
    }
  }
  return {
    /** Only the hosted publication authority may use this entry point. Never
     * release a migration role through the production runtime transport. */
    withProductionRuntimeCredential<T>(input:CredentialRequest & Readonly<{scope:import("./standaloneDatabaseLifecycle").ProductionDatabaseScope;allocationId:string}>,consume:(credential:DevelopmentDatabaseCredential)=>Promise<T>){
      requireThat(isProductionDatabaseScope(input.scope)&&typeof input.allocationId==="string"&&/^[a-f0-9]{32}$/.test(input.allocationId),"APP_DATABASE_SCOPE_INVALID");
      return withCredential(input,"runtime",consume,input.allocationId);
    },
    /** Private committed-publication browser only. The caller must independently
     * revalidate the full committed hosting grant before and after the read.
     * Existing pending deployment/migration authority is unchanged. */
    withCommittedProductionBrowserCredential<T>(input:CredentialRequest & Readonly<{scope:import("./standaloneDatabaseLifecycle").ProductionDatabaseScope;allocationId:string;selection:CommittedDatabaseSelection}>,consume:(credential:DevelopmentDatabaseCredential)=>Promise<T>){
      const s=input.selection;
      requireThat(isProductionDatabaseScope(input.scope)&&/^[a-f0-9]{32}$/.test(input.allocationId)&&s&&[s.operationId,s.deploymentId].every(v=>typeof v==="string"&&/^[A-Za-z0-9_-]{4,128}$/.test(v))&&typeof s.generation==="string"&&/^[1-9][0-9]{0,18}$/.test(s.generation)&&BigInt(s.generation)<=9223372036854775807n&&typeof s.activationToken==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\+00:00$/.test(s.activationToken),"APP_DATABASE_SCOPE_INVALID");
      return withCredential(input,"runtime",consume,input.allocationId,s);
    },
    withRuntimeCredential<T>(input:CredentialRequest, consume:(credential:DevelopmentDatabaseCredential)=>Promise<T>) {return withCredential(input,"runtime",consume);},
    withMigrationCredential<T>(input:CredentialRequest, consume:(credential:DevelopmentDatabaseCredential)=>Promise<T>) {return withCredential(input,"migration",consume);},
  };
}

/** Server-side observation of the durable allocation journal. No credentials,
 * endpoint, database name, or resource identifier enters model evidence. */
export type DevelopmentDatabaseObservation = "not-provisioned" | "allocated" | "reconciliation-required" | "unknown";
export async function observeOwnedDevelopmentDatabase(client: Pick<PrismaClient,"buildProject">, scope: DatabaseScope): Promise<DevelopmentDatabaseObservation> {
  try {
    requireThat(!("environment" in scope),"APP_DATABASE_SCOPE_INVALID");
    const owner = await client.buildProject.findFirst({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:scope.ownerId,currentVersion:scope.sourceVersion,archivedAt:null}},select:{resources:{where:{provider:PROVIDER,config:{path:["environment"],equals:"development"}},select:{status:true,type:true}}}});
    if (!owner) return "unknown";
    const rows=owner.resources;
    if (!rows.length) return "not-provisioned";
    return rows.length===1 && rows[0]?.type==="database" && rows[0].status==="ready" ? "allocated" : "reconciliation-required";
  } catch { return "unknown"; }
}

export type StandaloneDatabaseAdminConfiguration = Readonly<{fence:ClusterFence;connect:AdminConnect}>;
/** Explicit operator configuration only. No platform DATABASE_URL fallback.
 * The actual cluster identity is checked before any remote measurement or DDL. */
export function configuredStandaloneDatabaseAdmin(env:Readonly<Record<string,string|undefined>>=process.env): StandaloneDatabaseAdminConfiguration {
  const applicationSystemId=env.ZOEBUILD_APP_DB_SYSTEM_ID??"", platformSystemId=env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID??"";
  const portText=env.ZOEBUILD_APP_DB_ADMIN_PORT??"", encoded=env.ZOEBUILD_APP_DB_ADMIN_CA_B64??"";
  requireThat(/^[0-9]{1,20}$/.test(applicationSystemId)&&/^[0-9]{1,20}$/.test(platformSystemId)&&applicationSystemId!==platformSystemId&&/^[1-9][0-9]{0,4}$/.test(portText)&&encoded.length>0&&encoded.length<=180000&&/^[A-Za-z0-9+/]+={0,2}$/.test(encoded),"APP_DATABASE_CONFIGURATION_REQUIRED");
  const ca=Buffer.from(encoded,"base64");
  requireThat(ca.toString("base64")===encoded,"APP_DATABASE_CONFIGURATION_REQUIRED");
  const fence=Object.freeze({applicationSystemId,platformSystemId,maintenanceDatabase:"postgres"});
  try {
    return Object.freeze({fence,connect:createStandalonePostgresAdminConnect({host:env.ZOEBUILD_APP_DB_ADMIN_HOST??"",port:Number(portText),caPem:ca.toString("utf8"),username:env.ZOEBUILD_APP_DB_ADMIN_USER??"",password:env.ZOEBUILD_APP_DB_ADMIN_PASSWORD??""})});
  } catch { throw new DatabaseLifecycleFault("APP_DATABASE_CONFIGURATION_REQUIRED"); }
}

async function assertPlatformJournalIdentity(client:Pick<PrismaClient,"$queryRaw">,fence:ClusterFence) {
  const [row]=await client.$queryRaw<Array<{ok:boolean}>>`SELECT EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name=${MIGRATION} AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AND (SELECT system_identifier::text=${fence.platformSystemId} FROM pg_control_system()) AND NOT pg_is_in_recovery() AS ok`;
  requireThat(row?.ok===true,"APP_DATABASE_JOURNAL_GUARD_REQUIRED");
}
async function assertApplicationCluster(session:AdminSession,fence:ClusterFence) {
  const result=await session.query(`SELECT current_database() AS db, system_identifier::text AS sid, NOT pg_is_in_recovery() AS writable, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin, current_user=session_user AS direct FROM pg_control_system()`);
  const row=result.rows[0];
  requireThat(result.rows.length===1&&row?.db==="postgres"&&row.sid===fence.applicationSystemId&&row.writable===true&&row.admin===true&&row.direct===true,"APP_DATABASE_CLUSTER_IDENTITY_MISMATCH");
}
/** The preflight makes no DDL changes and will not repair cluster-wide ACLs.
 * Provisioning still rechecks these conditions inside its own fresh sessions. */
export async function verifyStandaloneDatabaseAdmission(client:Pick<PrismaClient,"$queryRaw">,admin:StandaloneDatabaseAdminConfiguration) {
  await assertPlatformJournalIdentity(client,admin.fence);
  await admin.connect("postgres",async session=>{
    await assertApplicationCluster(session,admin.fence);
    const {rows}=await session.query(`SELECT EXISTS(SELECT 1 FROM pg_database d,LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a WHERE d.datallowconn AND a.grantee=0 AND a.privilege_type='CONNECT') AS unsafe`);
    requireThat(rows.length===1&&rows[0]?.unsafe===false,"APP_DATABASE_CLUSTER_PUBLIC_CONNECT_DENIED");
  });
}

/** Operator-only development pilot. No public API/agent caller, no automatic
 * allocation on opening a project. The exact owner, project and revision must
 * be explicitly selected by the operator. The normal plan quota is not yet an
 * application-database write authority, so customer provisioning stays closed. */
export async function provisionScopedDevelopmentDatabase(input:Readonly<{client:PrismaClient;scope:DatabaseScope;env:Readonly<Record<string,string|undefined>>;masterKey?:Uint8Array}>) {
  const {client,scope,env}=input;
  requireThat(!("environment" in scope)&&env.NODE_ENV==="development"&&isBuilderV1LocalTestDatabase(env)&&env.ZOEBUILD_APP_DB_DEV_OPERATOR_PROVISION==="1"&&env.ZOEBUILD_APP_DB_DEV_OWNER_ID===scope.ownerId&&env.ZOEBUILD_APP_DB_DEV_PROJECT_ID===scope.projectId&&/^[1-9][0-9]*$/.test(env.ZOEBUILD_APP_DB_DEV_SOURCE_VERSION??"")&&Number(env.ZOEBUILD_APP_DB_DEV_SOURCE_VERSION)===scope.sourceVersion,"APP_DATABASE_OPERATOR_SCOPE_REQUIRED");
  const admin=configuredStandaloneDatabaseAdmin(env);
  await verifyStandaloneDatabaseAdmission(client,admin);
  const authorize=async (candidate:DatabaseScope)=>{
    if(candidate.ownerId!==scope.ownerId||candidate.projectId!==scope.projectId||candidate.sourceVersion!==scope.sourceVersion)return false;
    const [identity]=await client.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${admin.fence.platformSystemId} FROM pg_control_system()) AS ok`;
    if(identity?.ok!==true)return false;
    return Boolean(await client.buildProject.findFirst({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:scope.ownerId,currentVersion:scope.sourceVersion,archivedAt:null}},select:{id:true}}));
  };
  return ensureDevelopmentDatabase({scope,authorize,journal:createStandaloneDatabaseJournal(client,input.masterKey),connect:admin.connect,fence:admin.fence});
}

export type StandaloneDatabaseUsage = Readonly<{state:"none"|"measured"|"unavailable";bytes:string|null;databaseCount:number|null}>;
const unavailableUsage:StandaloneDatabaseUsage=Object.freeze({state:"unavailable",bytes:null,databaseCount:null});
/** Measured physical bytes (including PostgreSQL metadata and indexes), not
 * quota settlement. Archived projects remain included. Snapshot ownership on
 * both sides of remote I/O; do not hold a platform transaction across it. */
export async function readOwnedStandaloneDatabaseUsage(client:Pick<PrismaClient,"$queryRaw"|"buildResource">,ownerId:string,loadAdmin:()=>StandaloneDatabaseAdminConfiguration=()=>configuredStandaloneDatabaseAdmin(),onFailure?:(issue:"missing"|"stale"|"inconsistent"|"inaccessible")=>void):Promise<StandaloneDatabaseUsage> {
  if (!ownerId) return unavailableUsage;
  const list=()=>client.buildResource.findMany({where:{provider:PROVIDER,buildProject:{codeProject:{ownerId}}},select:{id:true,buildProjectId:true,type:true,status:true,providerRef:true,config:true},orderBy:{id:"asc"}});
  try {
    const rows=await list();
    if (!rows.length) return {state:"none",bytes:"0",databaseCount:0};
    const admin=loadAdmin();
    await assertPlatformJournalIdentity(client,admin.fence);
    const names=new Set<string>(),retiredNames=new Set<string>();
    for (const row of rows) {
      const c=row.config;
      requireThat(c&&typeof c==="object"&&!Array.isArray(c)&&row.type==="database"&&(row.status==="ready"||row.status==="deleted")&&c.schemaVersion===1&&(c.environment==="development"||c.environment==="verification"||c.environment==="production")&&c.ownerId===ownerId&&c.clusterSystemId===admin.fence.applicationSystemId&&typeof c.allocationId==="string"&&row.providerRef===c.allocationId,"APP_DATABASE_USAGE_UNVERIFIED");
      const {database}=deriveAppDatabaseNames(row.buildProjectId,c.environment,c.allocationId);
      if(row.status==="deleted"){
        requireThat(c.environment==="verification"&&c.database===database&&!names.has(database)&&!retiredNames.has(database),"APP_DATABASE_USAGE_UNVERIFIED");
        retiredNames.add(database);continue;
      }
      requireThat(c.database===database&&!names.has(database)&&!retiredNames.has(database),"APP_DATABASE_USAGE_UNVERIFIED");
      names.add(database);
    }
    const bytes=await admin.connect("postgres",async session=>{
      await assertApplicationCluster(session,admin.fence);
      if(retiredNames.size){
        const check=await session.query(`SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname=ANY($1::text[])) AS present`,[[...retiredNames]]);
        requireThat(check.rows.length===1&&check.rows[0]?.present===false,"APP_DATABASE_USAGE_UNVERIFIED");
      }
      if(!names.size)return 0n;
      const response=await session.query(`SELECT datname AS name,pg_database_size(oid)::text AS bytes FROM pg_database WHERE datallowconn AND datname=ANY($1::text[])`,[[...names]]);
      requireThat(response.rows.length===names.size,response.rows.length<names.size?"APP_DATABASE_USAGE_MISSING":"APP_DATABASE_USAGE_UNVERIFIED");
      const seen=new Set<string>();let total=0n;
      for(const row of response.rows){requireThat(typeof row.name==="string"&&names.has(row.name)&&!seen.has(row.name)&&typeof row.bytes==="string"&&/^(0|[1-9][0-9]{0,19})$/.test(row.bytes),"APP_DATABASE_USAGE_UNVERIFIED");seen.add(row.name);total+=BigInt(row.bytes);}
      return total;
    });
    // Do not publish bytes if the journal changed while the remote scan ran.
    requireThat(JSON.stringify(rows)===JSON.stringify(await list()),"APP_DATABASE_USAGE_STALE");
    return names.size?{state:"measured",bytes:bytes.toString(),databaseCount:names.size}:{state:"none",bytes:"0",databaseCount:0};
  } catch(error) {
    onFailure?.(error instanceof DatabaseLifecycleFault?
      error.code==="APP_DATABASE_USAGE_MISSING"?"missing":error.code==="APP_DATABASE_USAGE_STALE"?"stale":"inconsistent":"inaccessible");
    return unavailableUsage;
  }
}

/** Trusted server-side cleanup only, after the migration/runtime sandbox is closed.
 * A failed or ambiguous disposal stays deleting; no automatic destructive retry.
 * Original owner, candidate digest and original revision metadata must match.
 * Cleanup can run after a saved revision advances or the project is archived. */
export async function retireVerificationAllocation(input:Readonly<{
 client:PrismaClient;scope:VerificationDatabaseScope;resourceId:string;admin:StandaloneDatabaseAdminConfiguration;
 authorize(scope:VerificationDatabaseScope):Promise<boolean>;
}>) {
 const {client,resourceId,admin,authorize}=input;
 const scope=Object.freeze({...input.scope});
 requireThat(isVerificationDatabaseScope(scope)&&/^[A-Za-z0-9_-]{4,128}$/.test(resourceId),"APP_DATABASE_SCOPE_INVALID");
 try {
  requireThat(await authorize(scope)===true,"APP_DATABASE_ADMISSION_DENIED");
  const allocation=await client.$transaction(async tx=>{
    await lockedScope(tx,scope,admin.fence,true);
    const row=await tx.buildResource.findFirst({where:{...allocationWhere(scope),id:resourceId},select:{id:true,status:true,config:true,secretRef:true,providerRef:true}});
    requireThat(row&&row.status==="ready"&&row.config&&typeof row.config==="object"&&!Array.isArray(row.config),"APP_DATABASE_RECONCILIATION_REQUIRED");
    const c=row.config as Record<string,unknown>;verifyAttempt(c,scope,true);
    requireThat(c.environment==="verification"&&c.ownerId===scope.ownerId&&c.clusterSystemId===admin.fence.applicationSystemId&&typeof c.allocationId==="string"&&c.allocationId===row.providerRef&&c.database===deriveAppDatabaseNames(scope.projectId,"verification",c.allocationId).database,"APP_DATABASE_BINDING_INVALID");
    const result=await tx.buildResource.updateMany({where:{...allocationWhere(scope),id:resourceId,status:"ready",providerRef:c.allocationId},data:{status:"deleting"}});
    requireThat(result.count===1,"APP_DATABASE_RECONCILIATION_REQUIRED");return c.allocationId;
  });
  requireThat(await authorize(scope)===true,"APP_DATABASE_RECONCILIATION_REQUIRED");
  await retireIndependentVerificationDatabase(admin.connect,admin.fence,{projectId:scope.projectId,allocationId:allocation});
  await client.$transaction(async tx=>{
    await lockedScope(tx,scope,admin.fence,true);
    const result=await tx.buildResource.updateMany({where:{...allocationWhere(scope),id:resourceId,status:"deleting",providerRef:allocation},data:{status:"deleted"}});
    requireThat(result.count===1,"APP_DATABASE_RECONCILIATION_REQUIRED");
  });
  return {state:"deleted" as const,resourceId};
 }catch(error){if(error instanceof DatabaseLifecycleFault)throw error;throw new DatabaseLifecycleFault("APP_DATABASE_RECONCILIATION_REQUIRED");}
}
