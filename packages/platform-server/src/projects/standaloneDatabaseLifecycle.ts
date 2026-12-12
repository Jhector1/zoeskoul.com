import { createAppDatabasePlan, provisionIndependentDatabase, type DatabasePlan, type AdminConnect, type ClusterFence } from "@zoeskoul/db";

/** The caller supplies trusted owner/revision authority. Verification additionally
 * binds one immutable attempt and exact candidate digest. Production allocation
 * is explicit and persistent; it does not admit migration or runtime execution. */
export type DatabaseScope = Readonly<{ ownerId: string; projectId: string; sourceVersion: number }>;
export type VerificationDatabaseScope = DatabaseScope & Readonly<{ attemptId: string; snapshotSha256: string }>;
export type ProductionDatabaseScope = DatabaseScope & Readonly<{ environment: "production" }>;
export function isProductionDatabaseScope(scope: DatabaseScope): scope is ProductionDatabaseScope {
  return "environment" in scope && scope.environment === "production" && !("attemptId" in scope) && !("snapshotSha256" in scope) && Number.isSafeInteger(scope.sourceVersion) && scope.sourceVersion > 0;
}
export function isVerificationDatabaseScope(scope: DatabaseScope): scope is VerificationDatabaseScope {
  const value=scope as Partial<VerificationDatabaseScope>;
  return !("environment" in scope) && typeof value.attemptId==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.attemptId) && typeof value.snapshotSha256==="string" && /^[0-9a-f]{64}$/.test(value.snapshotSha256);
}
export type JournalEntry = Readonly<{ resourceId: string; allocationId: string; state: "provisioning" | "ready" }>;
export type JournalBegin = Readonly<{ created: boolean; entry: JournalEntry }>;
export interface DatabaseJournal {
  begin(scope: DatabaseScope, plan: DatabasePlan, fence: ClusterFence): Promise<JournalBegin>;
  finish(scope: DatabaseScope, entry: JournalEntry, fence: ClusterFence): Promise<void>;
}
export class DatabaseLifecycleFault extends Error {
  constructor(readonly code: string) { super(code); this.name = "DatabaseLifecycleFault"; }
}
function requireThat(ok: unknown, code: string): asserts ok { if (!ok) throw new DatabaseLifecycleFault(code); }

/** No network side effect until journal + encrypted secrets are committed.
 * An ambiguous result remains provisioning, never auto-retries DDL, rotates
 * credentials or drops the allocation. No secret is returned to the caller. */
type EnsureInput = Readonly<{
  scope: DatabaseScope; journal: DatabaseJournal; connect: AdminConnect; fence: ClusterFence;
  authorize(scope: DatabaseScope): Promise<boolean>;
}>;
export async function ensureDevelopmentDatabase(input:EnsureInput) {
  requireThat(!("environment" in input.scope) && !("attemptId" in input.scope) && !("snapshotSha256" in input.scope),"APP_DATABASE_SCOPE_INVALID");
  return ensureIndependentDatabase(input,"development");
}
export async function ensureVerificationDatabase(input:Omit<EnsureInput,"scope"|"authorize"> & Readonly<{scope:VerificationDatabaseScope;authorize(scope:VerificationDatabaseScope):Promise<boolean>}>) {
  requireThat(isVerificationDatabaseScope(input.scope),"APP_DATABASE_SCOPE_INVALID");
  const scope=Object.freeze({...input.scope});
  return ensureIndependentDatabase({...input,scope,authorize:candidate=>isVerificationDatabaseScope(candidate)?input.authorize(candidate):Promise.resolve(false)},"verification");
}
/** Internal provisioning primitive only. The caller must provide fresh server-owned
 * publication admission. A ready allocation is not a migrated or served release. */
export async function ensureProductionDatabase(input:Omit<EnsureInput,"scope"|"authorize"> & Readonly<{scope:ProductionDatabaseScope;authorize(scope:ProductionDatabaseScope):Promise<boolean>}>) {
  requireThat(isProductionDatabaseScope(input.scope),"APP_DATABASE_SCOPE_INVALID");
  const scope=Object.freeze({...input.scope});
  return ensureIndependentDatabase({...input,scope,authorize:candidate=>isProductionDatabaseScope(candidate)?input.authorize(candidate):Promise.resolve(false)},"production");
}
async function ensureIndependentDatabase(input:EnsureInput,environment:"development"|"verification"|"production"): Promise<Readonly<{ resourceId: string; state: "ready" }>> {
  const { journal, connect, authorize } = input;
  const scope=Object.freeze({...input.scope}),fence=Object.freeze({...input.fence});
  requireThat(/^[A-Za-z0-9_-]{4,128}$/.test(scope.projectId) && typeof scope.ownerId === "string" && scope.ownerId.length > 0 && scope.ownerId.length <= 128 && Number.isSafeInteger(scope.sourceVersion) && scope.sourceVersion >= 0, "APP_DATABASE_SCOPE_INVALID");
  requireThat(/^[0-9]{1,20}$/.test(fence.applicationSystemId) && /^[0-9]{1,20}$/.test(fence.platformSystemId) && fence.applicationSystemId !== fence.platformSystemId && fence.maintenanceDatabase === "postgres", "APP_DATABASE_CLUSTER_FENCE_REQUIRED");
  try {
    requireThat(await authorize(scope) === true, "APP_DATABASE_ADMISSION_DENIED");
    const plan = createAppDatabasePlan(scope.projectId, environment);
    const { created, entry } = await journal.begin(scope, plan, fence);
    requireThat(!!entry.resourceId && /^[a-f0-9]{32}$/.test(entry.allocationId), "APP_DATABASE_JOURNAL_INVALID");
    if (!created) {
      requireThat(entry.state === "ready" && environment!=="verification", "APP_DATABASE_RECONCILIATION_REQUIRED");
      return { resourceId: entry.resourceId, state: "ready" };
    }
    requireThat(entry.state === "provisioning" && entry.allocationId === plan.allocationId, "APP_DATABASE_JOURNAL_INVALID");
    // Admission may have changed while the journal was committed. Fail closed.
    requireThat(await authorize(scope) === true, "APP_DATABASE_RECONCILIATION_REQUIRED");
    try {
      await provisionIndependentDatabase(connect, fence, plan);
      requireThat(await authorize(scope) === true, "APP_DATABASE_RECONCILIATION_REQUIRED");
      await journal.finish(scope, entry, fence);
    } catch { throw new DatabaseLifecycleFault("APP_DATABASE_RECONCILIATION_REQUIRED"); }
    return { resourceId: entry.resourceId, state: "ready" };
  } catch (error) {
    if (error instanceof DatabaseLifecycleFault) throw error;
    throw new DatabaseLifecycleFault("APP_DATABASE_JOURNAL_UNAVAILABLE");
  }
}
