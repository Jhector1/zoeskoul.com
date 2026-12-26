import {PreviewSetupError} from "./previewSetupError.js";
import {env} from "../../lib/env.js";
import {reserveWorkspaceRootCapacity} from "../workspace/workspacePolicy.js";
import {previewWriteBudget} from "./previewWorkspaceStorage.js";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import type { FullStackPreviewLease, SharedFullStackPreviewRegistry } from "./sharedPreviewRegistry.js";
import { standaloneDatabaseSourceRequiresBinding } from "./standaloneDatabasePreviewBinding.js";
import { assessTanstackDevelopmentPreviewUpdate } from "./tanstackDevelopmentPreviewAdmission.js";
import { createTanstackPreviewIdentity } from "./tanstackPreviewIdentity.js";
import { previewObservability, type PreviewObservability, type DevelopmentUpdateStage }
  from "./previewObservability.js";

export class DevelopmentPreviewUpdateFailure extends Error {
  constructor(readonly category: "pre_write_authority" | "quarantined",
    readonly stage: DevelopmentUpdateStage) {
    super(category === "quarantined" ? "Development preview update failed." :
      "Saved-source authority rejected the request.");
    this.name = "DevelopmentPreviewUpdateFailure";
  }
}

/**
 * Internal, non-routed development-preview transaction coordinator.
 *
 * The callbacks MUST be supplied by a future trusted service boundary:
 * - authorizeCurrentSavedSource: verifies actor/project ownership and exact
 *   DB-authoritative saved source bytes/revision, not browser-provided claims.
 *   Called BEFORE and AFTER the workspace write; its post-write check must
 *   reject a newly superseded DB revision before publishing the lease CAS.
 * - verifyLiveWorkspace: verifies the isolated Docker workspace is still live.
 * - applyApprovedSource: writes only the admitted paths to a verified private
 *   workspace using a path-safe, bounded filesystem capability.
 *
 * This module does not supply those privileges, expose a route, or create a
 * development lease. Until the filesystem and DB auth adapters exist, it may
 * only be exercised with injected test callbacks.
 */
export async function coordinateTanstackDevelopmentPreviewUpdate(input: Readonly<{
  registry: SharedFullStackPreviewRegistry;
  observability?: PreviewObservability;
  previewId: string;
  actorKey: string;
  /** Legacy internal callers may pass a previous source directly. Trusted
   * development updates MUST instead resolve it from the private source store
   * while holding the exclusive lease slot. Exactly one source form required. */
  previous?: ProductionBuildJobRequestV1;
  resolvePrevious?: (lease: FullStackPreviewLease) =>
    ProductionBuildJobRequestV1 | null | Promise<ProductionBuildJobRequestV1 | null>;
  next: ProductionBuildJobRequestV1;
  /** Called only after the lease CAS, while still in the exclusive slot.
   * Any failure quarantines/closes the lease; the source snapshot MUST NOT
   * be advanced before commit. */
  databaseHandoverAvailable?: (lease:FullStackPreviewLease)=>boolean;
  prepareDatabaseRevision?: (lease:FullStackPreviewLease,next:ProductionBuildJobRequestV1)=>Promise<(()=>Promise<void>)|null>;
  afterCommittedLease?: (lease: FullStackPreviewLease,
    next: ProductionBuildJobRequestV1) => void | Promise<void>;
  authorizeCurrentSavedSource: (actorKey: string,
    next: ProductionBuildJobRequestV1) => Promise<void>;
  verifyLiveWorkspace: (lease: FullStackPreviewLease) => Promise<boolean>;
  applyApprovedSource: (input: Readonly<{
    lease: FullStackPreviewLease;
    changedPaths: readonly string[];
    previous: ProductionBuildJobRequestV1;
    next: ProductionBuildJobRequestV1;
  }>) => Promise<void>;
}>): Promise<Readonly<{
  action: "updated" | "restart_required";
  sourceVersion: number;
  reason: string;
  changedPaths: readonly string[];
}>> {
  if (!input.previewId || !input.actorKey ||
      typeof input.authorizeCurrentSavedSource !== "function" ||
      typeof input.verifyLiveWorkspace !== "function" ||
      typeof input.applyApprovedSource !== "function" ||
      (input.previous === undefined) === (input.resolvePrevious === undefined) ||
      (input.resolvePrevious !== undefined && typeof input.resolvePrevious !== "function") ||
      (input.afterCommittedLease !== undefined && typeof input.afterCommittedLease !== "function"))
    throw new Error("Development preview authorization required.");

  const metrics = input.observability ?? previewObservability;
  const started = metrics.now();
  let stage: DevelopmentUpdateStage | null = "queue_wait";
  let stageStarted = started;
  let outcome: "ok" | "error" | "restart_required" = "error";
  function finishStage(result: "ok" | "error" | "restart_required") {
    if (stage !== null) metrics.recordDevelopmentUpdateStage(stage, result, metrics.now() - stageStarted);
    stage = null;
  }
  function advance(next: DevelopmentUpdateStage) {
    finishStage("ok"); stage = next; stageStarted = metrics.now();
  }
  let mustClose = false;
  try {
    const result = await input.registry.withDevelopmentUpdate(input.previewId, async initial => {
      advance("owner_check");
      // Refuse wrong actors before invoking potentially expensive callbacks.
      if (initial.ownerKey !== input.actorKey) throw new Error("Forbidden.");
      advance("pre_write_authority");
      try { await input.authorizeCurrentSavedSource(input.actorKey, input.next); }
      catch { throw new DevelopmentPreviewUpdateFailure("pre_write_authority", "pre_write_authority"); }
      advance("source_resolve");
      const lease = input.registry.assertDevelopmentUpdateOpen(
        input.previewId, initial.sourceVersion, initial.identity.fingerprint);
      // Resolve *inside* the exclusive update slot. A queued revision must
      // see the snapshot committed by its predecessor, not stale data obtained
      // before waiting. Never ask the browser for this historical snapshot.
      const previous = input.resolvePrevious
        ? await input.resolvePrevious(lease)
        : input.previous;
      if (!previous) throw new Error("Development preview canonical source unavailable.");
      input.registry.assertDevelopmentUpdateOpen(
        input.previewId, lease.sourceVersion, lease.identity.fingerprint);
      advance("admission");
      // Another tab may have committed this exact saved head while this
      // request was queued. Acknowledge only the canonical, independently
      // authorized identity and live workspace; never replay the write.
      if(input.resolvePrevious && input.next.sourceVersion===lease.sourceVersion) {
        const same=(request:ProductionBuildJobRequestV1)=>{
          if(request.buildProjectId!==lease.buildProjectId || request.sourceVersion!==lease.sourceVersion)return false;
          const candidate=createTanstackPreviewIdentity(request,lease.identity.runtimeImageId, lease.identity.toolchain);
          return candidate.fingerprint===lease.identity.fingerprint && candidate.sourceFingerprint===lease.identity.sourceFingerprint && candidate.dependencyFingerprint===lease.identity.dependencyFingerprint;
        };
        if(!same(previous)||!same(input.next))throw Error("Preview source is stale.");
        advance("workspace_verify");
        if(!await input.verifyLiveWorkspace(lease))throw Error("Preview not found.");
        advance("post_write_authority");
        await input.authorizeCurrentSavedSource(input.actorKey,input.next);
        input.registry.assertDevelopmentUpdateOpen(input.previewId,lease.sourceVersion,lease.identity.fingerprint);
        finishStage("ok");
        return {action:"updated" as const,sourceVersion:lease.sourceVersion,reason:"already_committed",changedPaths:[]};
      }
      const admission = assessTanstackDevelopmentPreviewUpdate({
        lease, actorKey: input.actorKey, previous, next: input.next,
        databaseHandoverAvailable:!!input.prepareDatabaseRevision&&input.databaseHandoverAvailable?.(lease)===true,
      });
      if (admission.action === "restart") {
        finishStage("restart_required");
        return {
        action: "restart_required" as const,
        sourceVersion: lease.sourceVersion,
        reason: admission.reason,
        changedPaths: admission.changedPaths,
        };
      }

      advance("workspace_verify");
      if (!await input.verifyLiveWorkspace(lease))
        throw new Error("Preview not found.");
      // A cancel/drain may begin during an awaited health check.
      input.registry.assertDevelopmentUpdateOpen(
        input.previewId, admission.expectedSourceVersion, lease.identity.fingerprint);
      const budget=previewWriteBudget(input.next,admission.changedPaths);
      const releaseHost=lease.reportStorage?await reserveWorkspaceRootCapacity(env.workspaceRoot,budget.host):undefined;
      let storageHold:Awaited<ReturnType<typeof input.registry.holdStorage>>|undefined;
      try{
      // Only changed private files are prospective retained storage. The
      // generation allowance lives on the host until the post-write scan.
      if(lease.reportStorage)storageHold=await input.registry.holdStorage(lease.ownerKey,budget.files,lease.reportStorage);
      let completeDatabaseRevision:(()=>Promise<void>)|null=null;
      if(standaloneDatabaseSourceRequiresBinding(previous)||standaloneDatabaseSourceRequiresBinding(input.next)){
        // The update slot already fences HTTP/HMR. Suspend the exact mounted
        // DB relay before Docker writes; a failed prepare must never write.
        try{completeDatabaseRevision=await input.prepareDatabaseRevision?.(lease,input.next)??null;}catch{/* fail closed */}
        if(!completeDatabaseRevision){finishStage("restart_required");return {action:"restart_required" as const,sourceVersion:lease.sourceVersion,reason:"database_revision_changed",changedPaths:admission.changedPaths};}
      }
      try {
        // If this begins, ANY failure is potentially a partial workspace
        // mutation. Quarantine before releasing the exclusive update slot.
        advance("workspace_write");
        input.registry.assertDevelopmentUpdateOpen(input.previewId,admission.expectedSourceVersion,lease.identity.fingerprint);
        await input.applyApprovedSource({
          lease, changedPaths: admission.changedPaths, previous, next: input.next,
        });
        // A newer saved version may have appeared while source was written.
        // Never publish a superseded revision even when Docker accepted it.
        advance("post_write_authority");
        await input.authorizeCurrentSavedSource(input.actorKey, input.next);
        // The live lease now accounts for the new blocks. Do not expose a
        // gap between removing the write budget and verifying the result.
        await storageHold?.resize(0);
        advance("lease_commit");
        input.registry.assertDevelopmentUpdateOpen(
          input.previewId, admission.expectedSourceVersion, lease.identity.fingerprint);
        const identity = createTanstackPreviewIdentity(
          input.next, lease.identity.runtimeImageId, lease.identity.toolchain);
        const committed = input.registry.commitDevelopmentUpdate(input.previewId, {
          expectedVersion: admission.expectedSourceVersion,
          expectedFingerprint: lease.identity.fingerprint,
          nextVersion: admission.nextSourceVersion,
          nextIdentity: identity,
        });
        // CAS + canonical source publication share the exclusive slot.
        // The old snapshot is no longer resolvable after CAS until this
        // callback succeeds. Failure enters the same quarantine path as a
        // partial filesystem write; no stale/half-committed preview escapes.
        advance("snapshot_publish");
        await input.afterCommittedLease?.(committed, input.next);
        // Release the database only after source and lease publication, while
        // the exclusive update slot still prevents external reads.
        input.registry.assertDevelopmentUpdateOpen(input.previewId,committed.sourceVersion,committed.identity.fingerprint);
        await completeDatabaseRevision?.();
        input.registry.assertDevelopmentUpdateOpen(input.previewId,committed.sourceVersion,committed.identity.fingerprint);
      } catch (error) {
        const failedStage = stage ?? "workspace_write";
        finishStage("error");
        mustClose = true;
        input.registry.quarantineDevelopmentUpdate(input.previewId);
        if(error instanceof PreviewSetupError)throw error;
        throw new DevelopmentPreviewUpdateFailure("quarantined", failedStage);
      }
      finishStage("ok");
      return {
        action: "updated" as const,
        sourceVersion: admission.nextSourceVersion,
        reason: admission.reason,
        changedPaths: admission.changedPaths,
      };
      }finally{
        releaseHost?.();
        storageHold?.release();
        if(lease.reportStorage)await input.registry.syncStorage(lease.ownerKey,lease.reportStorage,false)
          .catch(()=>console.warn("PREVIEW_STORAGE_RECONCILE_PENDING"));
      }
    });
    outcome = result.action === "updated" ? "ok" : "restart_required";
    return result;
  } catch (error) {
    finishStage("error");
    throw error;
  } finally {
    if (mustClose) {
      // Must happen AFTER the exclusive transaction has released its slot.
      // If Docker teardown fails, the quarantined lease remains reserved.
      const cleanupStarted = metrics.now();
      try {
        await input.registry.close(input.previewId);
        metrics.recordDevelopmentUpdateStage("cleanup", "ok", metrics.now() - cleanupStarted);
      } catch {
        metrics.recordDevelopmentUpdateStage("cleanup", "error", metrics.now() - cleanupStarted);
      }
    }
    metrics.recordDevelopmentUpdateStage("total", outcome, metrics.now() - started);
  }
}
