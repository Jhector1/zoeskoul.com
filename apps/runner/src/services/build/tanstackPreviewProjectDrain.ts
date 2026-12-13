import type { DevelopmentMigrationIdentity } from "./previewProjectDrainPolicy.js";
import { sharedPreviewProjectDrains } from "./sharedPreviewRuntimeState.js";
import { sharedFullStackPreviews } from "./sharedPreviewRegistry.js";

/**
 * The canonical TanStack-only project-deletion barrier. New preview starts
 * are rejected by the same sharedPreviewProjectDrains gate. The caller must
 * supply the authenticated actor; the browser never chooses an owner key.
 *
 * A failed Docker/workspace teardown keeps the lease counted and leaves the
 * project drain in place. No database deletion may proceed until every
 * matching lease closes successfully and cleanup has been verified.
 */
export async function drainTanstackProjectPreviews(input: Readonly<{
  ownerKey: string;
  buildProjectId: string;
  deletionOperationId?: string;
}>) {
  const drainId = sharedPreviewProjectDrains.beginDrain(input.ownerKey, input.buildProjectId, input.deletionOperationId);
  const stoppedCount = await sharedFullStackPreviews.drain(input.ownerKey, input.buildProjectId);
  if (sharedFullStackPreviews.list().some(lease =>
      lease.ownerKey === input.ownerKey && lease.buildProjectId === input.buildProjectId)) {
    throw new Error("Preview cleanup could not be verified.");
  }
  return { ok: true as const, drainId, stoppedCount };
}

/** Releasing a deletion barrier requires the exact owner/project/drain token. */
export function releaseTanstackProjectPreviewDrain(input: Readonly<{
  ownerKey: string;
  buildProjectId: string;
  drainId: string;
}>): boolean {
  return sharedPreviewProjectDrains.releaseDrain(input.ownerKey, input.buildProjectId, input.drainId);
}

/** Private migration-only barrier. Failure intentionally retains the drain.
 * The platform must also retain its durable migration journal and independently
 * prove absence of application DB sessions before granting DDL credentials. */
export async function drainTanstackDevelopmentMigrationPreviews(identity:DevelopmentMigrationIdentity){
  const scope=sharedPreviewProjectDrains.beginMigrationDrain(identity);
  await sharedFullStackPreviews.drain(scope.ownerKey,scope.projectId);
  if(sharedFullStackPreviews.stateForProject(scope.ownerKey,scope.projectId)!=="idle"||sharedFullStackPreviews.list().some(l=>l.ownerKey===scope.ownerKey&&l.buildProjectId===scope.projectId))throw Error("APP_DATABASE_MIGRATION_DRAIN_UNCONFIRMED");
  sharedPreviewProjectDrains.markMigrationDrainReady(scope);
  return scope;
}
