import { ZOEBUILD_PREVIEW_RETENTION, ZOEBUILD_PREVIEW_CAPACITY } from "@zoeskoul/build-executor-contracts";
import { PreviewCapacityWaitQueue } from "./previewCapacityWaitQueue.js";
import { env } from "../../lib/env.js";
import { countActiveSessionsForActor, countActiveSessionsGlobal } from "../sessions/sessionStore.js";
import { consumeStartToken } from "../sessions/startRateLimit.js";
import { sharedFullStackPreviews } from "./sharedPreviewRegistry.js";
import { assertZoeBuildPreviewCapacity, resolveZoeBuildPreviewSlotLimit, ZoeBuildPreviewCapacityError, ZoeBuildPreviewOwnerLimitError } from "./zoeBuildPreviewCapacity.js";

/** Admission for the sole supported TanStack Start preview runtime.
 * A reservation counts from startup until verified container/workspace teardown.
 * The single-process Runner uses the existing shared admission queue and the
 * shared lease registry; no extra Docker executor or owner-chosen identity.
 */
const pendingByActor = new Map<string, number>();
let pendingGlobal = 0;
export const previewCapacityWaitQueue = new PreviewCapacityWaitQueue();
export const TANSTACK_PREVIEW_HARD_LIFETIME_MS = ZOEBUILD_PREVIEW_RETENTION.immutableHardMs;
// Development browser grants have a separately enforced twelve-hour absolute
// lifetime. Keep an actively used mutable runtime available across its
// authorized grant renewals, while preserving a finite server-side hard cap.
export const TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS = ZOEBUILD_PREVIEW_RETENTION.developmentHardMs;
function slotLimit() {
  return resolveZoeBuildPreviewSlotLimit({
    memoryBudgetMiB:process.env.RUNNER_PREVIEW_BUDGET_MEMORY_MIB,
    cpuBudgetMillis:process.env.RUNNER_PREVIEW_BUDGET_CPU_MILLIS,
    installMemoryBytes:env.previewInstallMemoryLimitBytes,
    runtimeMemoryBytes:env.buildMemoryLimitBytes,cpuQuota:env.buildCpuQuota,
    globalLimit:env.maxConcurrentGlobal,
  });
}

export function previewOwnerLimit():number {
  // The reviewed Runner actor setting is the single operator control for
  // concurrent previews (including shared code sessions). Unconfigured
  // installations keep the conservative default of two; host/global limits
  // and verified teardown remain separate hard admission constraints.
  return process.env.RUNNER_MAX_CONCURRENT_PER_ACTOR===undefined
    ? Math.min(ZOEBUILD_PREVIEW_CAPACITY.defaultPerOwner,env.maxConcurrentPerActor) : env.maxConcurrentPerActor;
}
export function previewOwnerUsage(ownerKey:string) {
  return {limit:previewOwnerLimit(),pendingStarts:pendingByActor.get(ownerKey)??0,
    otherSessions:countActiveSessionsForActor(ownerKey)};
}
function activeForActor(ownerKey: string): number {
  return sharedFullStackPreviews.countForOwner(ownerKey) + (pendingByActor.get(ownerKey) ?? 0);
}


/** Check the same counters for both early rejection and final reservation.
 * A same-project reattachment or replacement is checked only at reservation,
 * after the canonical lifecycle has reused or verified teardown of its lease. */
export function tanstackPreviewOwnerAtLimit(owner: string, freshOnly=false): boolean {
  const now=Date.now();
  const active=freshOnly
    ? sharedFullStackPreviews.list().filter(lease=>lease.ownerKey===owner &&
        now-lease.lastActivityAt<(lease.mode==="development"?ZOEBUILD_PREVIEW_RETENTION.developmentIdleMs:ZOEBUILD_PREVIEW_RETENTION.immutableIdleMs) &&
        now-lease.createdAt<(lease.mode==="development"?TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS:TANSTACK_PREVIEW_HARD_LIFETIME_MS)).length
      +(pendingByActor.get(owner)??0)
    : activeForActor(owner);
  return countActiveSessionsForActor(owner)+active>=previewOwnerLimit();
}

export function assertTanstackPreviewOwnerCapacity(ownerKey: string, projectId: string): void {
  if (tanstackPreviewOwnerAtLimit(ownerKey)) {
    previewCapacityWaitQueue.forget(ownerKey,projectId);
    throw new ZoeBuildPreviewOwnerLimitError(previewOwnerLimit());
  }
}

/** Reclaim only verifiedly closed idle leases, never an active foreign preview.
 * Failed Docker/workspace teardown MUST propagate and retain its lease.
 * This also retries expiration cleanup on every admitted preview start.
 */
export async function reclaimTanstackPreviewCapacity(ownerKey: string, buildProjectId: string): Promise<void> {
  if (!ownerKey || !buildProjectId) throw new Error("Preview identity required.");
  const now = Date.now();
  await sharedFullStackPreviews.sweep(now, ZOEBUILD_PREVIEW_RETENTION.immutableIdleMs, TANSTACK_PREVIEW_HARD_LIFETIME_MS,
    TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS, ZOEBUILD_PREVIEW_RETENTION.developmentIdleMs);
  // No pressure-driven eviction: a new tab/project never steals a fresh
  // lease, regardless of ownership. The canonical expiry sweep is sufficient.
}

/** The existing code-run start-rate budget is charged only after capacity admission.
 * Live, starting and quarantined leases share the reviewed resource ceiling.
 */
export function reserveTanstackPreviewCapacity(ownerKey: string, projectId: string,
  replacingExistingLease = false): () => void {
  if (!ownerKey || !projectId) throw new Error("Preview identity required.");
  assertTanstackPreviewOwnerCapacity(ownerKey,projectId);
  const eligible=(owner:string)=>!tanstackPreviewOwnerAtLimit(owner);
  const globalCount = countActiveSessionsGlobal() + sharedFullStackPreviews.count() + pendingGlobal;
  const limit=slotLimit();
  const available=globalCount<env.maxConcurrentGlobal && sharedFullStackPreviews.count()+pendingGlobal<limit;
  // A verified retired lease may recover its existing slot without competing
  // with cold projects. All hard resource and per-owner limits still apply.
  if (!(replacingExistingLease && available && eligible(ownerKey)) &&
      !previewCapacityWaitQueue.mayAdmit(ownerKey,projectId,available,eligible)) {
    assertTanstackPreviewOwnerCapacity(ownerKey,projectId);
    throw new ZoeBuildPreviewCapacityError("Runner is busy. Preview capacity is temporarily full.");
  }
  assertZoeBuildPreviewCapacity(sharedFullStackPreviews.count(), pendingGlobal, slotLimit());
  // If the existing rate limiter denies this request, do not hold the queue
  // hostage. A later authorized attempt rejoins at the tail.
  previewCapacityWaitQueue.forget(ownerKey,projectId);
  consumeStartToken(ownerKey, "code");
  pendingByActor.set(ownerKey, (pendingByActor.get(ownerKey) ?? 0) + 1);
  pendingGlobal++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (pendingByActor.get(ownerKey) ?? 1) - 1;
    if (remaining > 0) pendingByActor.set(ownerKey, remaining);
    else pendingByActor.delete(ownerKey);
    pendingGlobal--;
  };
}
