import {createHmac} from "node:crypto";
import { PreviewSetupError } from "../services/build/previewSetupError.js";
import { PreviewUserPausedError } from "../services/build/sharedPreviewRegistry.js";
import type { Request, RequestHandler } from "express";
import { PreviewProjectDrainingError } from "../services/build/previewProjectDrainPolicy.js";
import { assertZoebuildPreviewAdmissionOpen, ZoebuildPreviewMaintenanceError } from "../services/build/zoebuildPreviewAdmission.js";
import { TanstackPreviewHmrSourceCompatibilityError } from "../services/build/tanstackPreviewRuntimePolicy.js";
import {
  parseTrustedBuildJobRequest, parseDetachedTanstackBuildRequest, isWorkingPreviewCursor,
  type ProductionBuildJobRequestV1, type DetachedTanstackBuildRequest,
} from "@zoeskoul/build-executor-contracts";
import { getRequiredActorKey } from "../middleware/serviceAuth.js";
import { authorizeTanstackPreviewSource } from
  "../services/build/tanstackPreviewSourceAuthorization.js";
import { assertCurrentTanstackSavedSourceAtZoeBuild, resolveCurrentDetachedTanstackSavedSourceAtZoeBuild, SavedSourceAuthorityConflict } from
  "../services/build/tanstackSavedSourceAuthorityClient.js";
import { resolveTanstackPreviewIdentity } from
  "../services/build/tanstackPreviewIdentity.js";
import { startAdmittedTanstackDevelopmentPreview } from
  "../services/build/tanstackPreviewSharedLifecycle.js";

import { ZoeBuildPreviewCapacityError, ZoeBuildPreviewOwnerLimitError } from "../services/build/zoeBuildPreviewCapacity.js";
import { RunnerWorkspaceCapacityError } from "../services/workspace/workspacePolicy.js";
import { nativePreviewStartupProgress } from "../services/build/nativePreviewStartupProgress.js";
import { previewObservability } from "../services/build/previewObservability.js";

const ACTOR_KEY = /^u:[0-9a-f]{64}$/;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type FailureStage = "dependency_authorization" | "saved_source_authority" |
  "runtime_identity" | "lease_admission" | "capacity" | "driver_validation" |
  "recovery_journal" | "workspace" | "dependencies" | "container" |
  "readiness" | "saved_source_recheck";

function isSavedSourceAuthorityStage(stage: FailureStage): boolean {
  return stage === "saved_source_authority" ||
    stage === "saved_source_recheck";
}

function failureCategory(stage: FailureStage, error: unknown) {
  if (stage==="runtime_identity" && error instanceof Error && error.message==="ZOEBUILD_OJ_RUNTIME_UNAVAILABLE") return "oj_runtime_unavailable";
  if (error instanceof TanstackPreviewHmrSourceCompatibilityError)
    return "source_hmr_incompatible";
  if (stage === "saved_source_authority" || stage === "saved_source_recheck")
    return "source_authority_rejected";
  if (stage === "runtime_identity") return "runtime_identity_failed";
  if (stage === "lease_admission") return "lease_or_reattachment";
  if (stage === "capacity") return "capacity_rejected";
  if (stage === "driver_validation") return "driver_validation_failed";
  if (stage === "recovery_journal") return "recovery_journal_failed";
  if (stage === "workspace") return "workspace_failed";
  if (stage === "dependencies") return "dependencies_failed";
  if (stage === "container") return "container_failed";
  if (stage === "readiness") return "readiness_failed";
  return "startup_failed";
}
type Preview = Awaited<ReturnType<typeof startAdmittedTanstackDevelopmentPreview>>;
type Dependencies = Readonly<{
  enabled: () => boolean;
  actorKey: (req: Request) => string;
  parse: (body: unknown) => ProductionBuildJobRequestV1 | DetachedTanstackBuildRequest;
  resolveDetached?: (actorKey: string, request: DetachedTanstackBuildRequest) => Promise<ProductionBuildJobRequestV1>;
  verifySignedLock: (request: ProductionBuildJobRequestV1) => void;
  assertSavedSource: (actorKey: string, request: ProductionBuildJobRequestV1) => Promise<void>;
  resolveIdentity: (request: ProductionBuildJobRequestV1) =>
    Promise<Parameters<typeof startAdmittedTanstackDevelopmentPreview>[0]["identity"]>;
  start: (input: Parameters<typeof startAdmittedTanstackDevelopmentPreview>[0]) => Promise<Preview>;
}>;

export function parseTanstackDevelopmentStartSource(body: unknown): ProductionBuildJobRequestV1 | DetachedTanstackBuildRequest {
  if(body && typeof body==="object" && "browserChecks" in body)throw new Error("Functional checks are candidate-only.");
  if (body && typeof body === "object" && "transport" in body) {
    return parseDetachedTanstackBuildRequest(body);
  }
  const candidate = parseTrustedBuildJobRequest(body);
  // The trusted parser also accepts dependency-lock-bootstrap requests.
  // Startup is restricted to authorized production-build source only.
  if (candidate.operation !== "production-build") {
    throw new Error("Development startup requires production-build source.");
  }
  return candidate;
}

const productionDeps: Dependencies = {
  enabled: () => process.env.RUNNER_EXECUTION_POOL === "zoebuild",
  actorKey: getRequiredActorKey,
  parse: parseTanstackDevelopmentStartSource,
  resolveDetached: resolveCurrentDetachedTanstackSavedSourceAtZoeBuild,
  verifySignedLock: authorizeTanstackPreviewSource,
  assertSavedSource: assertCurrentTanstackSavedSourceAtZoeBuild,
  resolveIdentity: resolveTanstackPreviewIdentity,
  start: startAdmittedTanstackDevelopmentPreview,
};

/** Phase 4D private startup. Normal requireServiceAuth middleware precedes
 * this route. No browser/Next.js route calls it until the Phase 4E transport
 * and acceptance work has been validated. ALL submitted bytes are verified
 * against the DB; the signed dependency lock is checked independently.
 */
export function makeTanstackDevelopmentStartRoute(
  deps: Dependencies = productionDeps,
): RequestHandler {
  return async (req, res) => {
    if (!deps.enabled()) return res.status(404).json({ok:false,code:"NOT_FOUND"});
    const startedAt=previewObservability.now();
    let actorKey: string;
    let submitted: ProductionBuildJobRequestV1 | DetachedTanstackBuildRequest;
    const requestId = req.header("x-request-id")?.trim();
    try {
      actorKey = deps.actorKey(req);
      if (!ACTOR_KEY.test(actorKey)) throw new Error("Invalid actor identity.");
      submitted = deps.parse(req.body);
      if (submitted.operation !== "production-build" ||
          submitted.stackId !== "tanstack-start-v1" ||
          submitted.templateId !== "tanstack-start-v1" ||
          !Number.isSafeInteger(submitted.sourceVersion) || submitted.sourceVersion < 1 ||
          ("transport" in submitted && !deps.resolveDetached))
        throw new Error("Invalid development source.");
    } catch {
      return res.status(400).json({ok:false,code:"INVALID_REQUEST"});
    }
    if (requestId !== undefined && !REQUEST_ID.test(requestId))
      return res.status(400).json({ok:false,code:"INVALID_REQUEST"});
    const telemetry = previewObservability.beginNativeStartup(startedAt);
    const progress=requestId?nativePreviewStartupProgress.begin(actorKey,{requestId,buildProjectId:submitted.buildProjectId,sourceVersion:submitted.sourceVersion},()=>telemetry.snapshot()):null;
    let outcome: "ok" | "error" = "error";
    let workload:string|undefined;
    let toolchain: {name:string;version:string}|undefined;
    let stage: FailureStage = "dependency_authorization";
    try {
      // Never allocate a Docker sandbox without current DB authority.
      assertZoebuildPreviewAdmissionOpen();
      let request: ProductionBuildJobRequestV1;
      if ("transport" in submitted) {
        // Source authority independently verifies the approved lock and
        // exact DB source before returning any bytes. Then the Runner verifies
        // the signed lock locally before any identity or Docker allocation.
        telemetry.enter("source_authority");
        stage = "saved_source_authority";
        const manifest = submitted;
        request = await previewObservability.measureStartupDetail("native_source_authority", () => deps.resolveDetached!(actorKey, manifest));
        stage = "dependency_authorization";
      } else request = submitted;
      telemetry.enter("signed_lock");
      deps.verifySignedLock(request);
      // The detached reader already performed current owner/revision, exact
      // manifest and byte verification. Inline requests have no such proof.
      // Keep the lifecycle's fresh authorization before allocation/reattachment
      // and after readiness; never cache authorization or skip a lifecycle fence.
      if (!("transport" in submitted)) {
        telemetry.enter("source_authority");
        stage = "saved_source_authority";
        await previewObservability.measureStartupDetail("native_source_authority", () => deps.assertSavedSource(actorKey, request));
      }
      progress?.sourceVerified();
      telemetry.enter("runtime_identity");
      stage = "runtime_identity";
      const identity = await previewObservability.measureStartupDetail("native_runtime_identity", () => deps.resolveIdentity(request));
      // The actor key is a private server-derived pseudonym. Keep the
      // comparison independent of compiler and runtime image for A/B runs.
      workload=createHmac("sha256",actorKey).update(JSON.stringify([
        "preview-workload-v1",request.buildProjectId,request.sourceVersion,identity.sourceFingerprint,
      ])).digest("hex").slice(0,24);
      toolchain={name:identity.toolchain??"vite",version:identity.toolchainVersion??"lockfile"};
      // The lifecycle rechecks the DB before launch AND after readiness.
      stage = "lease_admission";
      assertZoebuildPreviewAdmissionOpen();
      telemetry.enter("lease_admission");
      const preview = await deps.start({
        ownerKey:actorKey, request, identity, telemetry,
        authorize:async (ownerKey, candidate) => {
          stage = "saved_source_recheck";
          telemetry.enter("signed_lock");
          deps.verifySignedLock(candidate);
          telemetry.enter("source_recheck");
          await previewObservability.measureStartupDetail("native_source_recheck", () => deps.assertSavedSource(ownerKey,candidate));
          telemetry.enter("lease_admission");
          stage = "lease_admission";
        },
        onPhase:(phase) => {
          stage = phase === "queued" ? "lease_admission" : phase;
          // driver_validation is reached only after the real capacity reservation.
          if(phase==="driver_validation")progress?.capacityReserved();
        },
      });
      // This remains private to the service-to-service client. The legacy
      // browser capability routes explicitly exclude development leases.
      telemetry.enter("response");
      outcome = "ok";
      return res.status(200).json({ok:true,preview});
    } catch (error) {
      // A private working checkpoint can be superseded during startup. Keep
      // the final authority fence; tell the editor to reconcile its head,
      // rather than reporting an unrelated infrastructure outage.
      if (isWorkingPreviewCursor(submitted.sourceVersion) && error instanceof SavedSourceAuthorityConflict &&
          isSavedSourceAuthorityStage(stage)){
        console.info("RUNNER development preview working source changed", {requestCorrelation:requestId??"unavailable",stage,status:409});
        return res.status(409).json({ok:false,code:"BUILD_PREVIEW_SOURCE_CONFLICT"});
      }
      if (stage === "lease_admission" && error instanceof PreviewProjectDrainingError)
        return res.status(503).json({ok:false,code:"PREVIEW_PROJECT_DRAINING"});
      if (error instanceof ZoebuildPreviewMaintenanceError)
        return res.status(503).json({ok:false,code:"PREVIEW_MAINTENANCE"});
      if (error instanceof PreviewUserPausedError)
        return res.status(503).json({ok:false,code:"PREVIEW_USER_PAUSED"});
      if (error instanceof ZoeBuildPreviewOwnerLimitError)
        return res.status(429).json({ok:false,code:"PREVIEW_OWNER_LIMIT"});
      if (error instanceof ZoeBuildPreviewCapacityError)
        return res.status(429).json({ok:false,code:"PREVIEW_CAPACITY"});
      if (error instanceof PreviewSetupError) {
        console.warn("RUNNER development preview setup rejected", {
          requestCorrelation: requestId ?? "unavailable", stage, step:error.step, code:error.code, status:503,
        });
        return res.status(503).json({ok:false,code:error.code});
      }
      if (error instanceof RunnerWorkspaceCapacityError) {
        console.warn("RUNNER development preview capacity rejected", {
          requestCorrelation: requestId ?? "unavailable", stage, code: error.code, status: 503,
          ...(error.disk ? {disk:error.disk} : {}),
        });
        return res.status(503).json({ok:false,code:error.code});
      }
      console.warn("RUNNER development preview start failed", {
        requestCorrelation: requestId ?? "unavailable",
        stage,
        category: failureCategory(stage, error),
        status: 503,
      });
      // No source bytes, dependency approvals or Docker internals in errors.
      return res.status(503).json({ok:false,code:"DEVELOPMENT_START_UNAVAILABLE"});
    } finally {
      telemetry.finish(outcome);
      progress?.finish();
      // One redacted timing record for the exact Web request. Do not include
      // source, owner/project/preview IDs, capabilities, or runtime logs.
      const stages=telemetry.snapshot().stages;
      const path=stages.workspace_create.durationMs!==undefined?"startup":
        outcome==="ok"&&stages.reuse_health_check.outcome==="ok"?"reuse":"incomplete";
      // Default console inspection truncates nested phase counters to [Object].
      console.info("RUNNER development preview timing", JSON.stringify({
        requestCorrelation: requestId, outcome, toolchain, workload, sourceVersion:submitted.sourceVersion,
        path, attribution:telemetry.attribution(), stages,
      }));
    }
  };
}

export const startTanstackDevelopmentPreviewRoute = makeTanstackDevelopmentStartRoute();
