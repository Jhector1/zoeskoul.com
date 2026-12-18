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
const IDLE_MS = 10 * 60_000;
export const TANSTACK_PREVIEW_HARD_LIFETIME_MS = 60 * 60_000;
// Development browser grants have a separately enforced twelve-hour absolute
// lifetime. Keep an actively used mutable runtime available across its
// authorized grant renewals, while preserving a finite server-side hard cap.
export const TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS = 12 * 60 * 60_000;
function slotLimit() {
  return resolveZoeBuildPreviewSlotLimit({
    memoryBudgetMiB:process.env.RUNNER_PREVIEW_BUDGET_MEMORY_MIB,
    cpuBudgetMillis:process.env.RUNNER_PREVIEW_BUDGET_CPU_MILLIS,
    installMemoryBytes:env.previewInstallMemoryLimitBytes,
    runtimeMemoryBytes:env.buildMemoryLimitBytes,cpuQuota:env.buildCpuQuota,
    globalLimit:env.maxConcurrentGlobal,
  });
}

function activeForActor(ownerKey: string): number {
  return sharedFullStackPreviews.countForOwner(ownerKey) + (pendingByActor.get(ownerKey) ?? 0);
}


/** Reclaim only verifiedly closed idle leases, never an active foreign preview.
 * Failed Docker/workspace teardown MUST propagate and retain its lease.
 * This also retries expiration cleanup on every admitted preview start.
 */
export async function reclaimTanstackPreviewCapacity(ownerKey: string, buildProjectId: string): Promise<void> {
  if (!ownerKey || !buildProjectId) throw new Error("Preview identity required.");
  const now = Date.now();
  await sharedFullStackPreviews.sweep(now, IDLE_MS, TANSTACK_PREVIEW_HARD_LIFETIME_MS,
    TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS);
  // No pressure-driven eviction: a new tab/project never steals a fresh
  // lease, regardless of ownership. The canonical expiry sweep is sufficient.
}

/** The existing code-run start-rate budget is charged only after capacity admission.
 * Live, starting and quarantined leases share the reviewed resource ceiling.
 */
export function reserveTanstackPreviewCapacity(ownerKey: string, projectId: string,
  replacingExistingLease = false): () => void {
  if (!ownerKey || !projectId) throw new Error("Preview identity required.");
  if (activeForActor(ownerKey) >= env.maxConcurrentPerActor) {
    previewCapacityWaitQueue.forget(ownerKey,projectId);
    throw new ZoeBuildPreviewOwnerLimitError(env.maxConcurrentPerActor);
  }
  const eligible=(owner:string)=>countActiveSessionsForActor(owner)+activeForActor(owner)<env.maxConcurrentPerActor;
  const globalCount = countActiveSessionsGlobal() + sharedFullStackPreviews.count() + pendingGlobal;
  const limit=slotLimit();
  const available=globalCount<env.maxConcurrentGlobal && sharedFullStackPreviews.count()+pendingGlobal<limit;
  // A verified retired lease may recover its existing slot without competing
  // with cold projects. All hard resource and per-owner limits still apply.
  if (!(replacingExistingLease && available && eligible(ownerKey)) &&
      !previewCapacityWaitQueue.mayAdmit(ownerKey,projectId,available,eligible)) {
    if(!eligible(ownerKey))throw new ZoeBuildPreviewCapacityError(`Too many active sessions. Limit is ${env.maxConcurrentPerActor} per user.`);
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
