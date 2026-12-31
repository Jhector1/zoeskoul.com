import { ownerPreviewSessionsRoute } from "./routes/build.previews.ownerSessions.js";
import express from "express";
import { BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES, DETACHED_WORKER_CONTENT_TYPE } from "@zoeskoul/build-executor-contracts";
import { requireServiceAuth } from "./middleware/serviceAuth.js";
import { withProductionBodyAdmission } from "./middleware/productionBodyAdmission.js";
import { executionPoolGuard } from "./middleware/executionPoolGuard.js";
import { claimLearningIdeWindowRoute } from "./routes/sessions.ide.claim.js";
import { startSessionRoute } from "./routes/sessions.start.js";
import { startAdminSessionRoute } from "./routes/sessions.admin.start.js";
import { verifyAdminFilesystemRoute } from "./routes/sessions.admin.verifyFilesystem.js";
import { revokeAdminSessionsRoute } from "./routes/sessions.admin.revoke.js";
import { adminLabControlRoute, adminLabControlStatusRoute } from "./routes/sessions.admin.control.js";
import { blockAdminWorkspaceApis } from "./middleware/adminWorkspaceBoundary.js";
import { inputSessionRoute } from "./routes/sessions.input.js";
import { cancelSessionRoute } from "./routes/sessions.cancel.js";
import { streamSessionRoute } from "./routes/sessions.stream.js";
import { resizeSessionRoute } from "./routes/sessions.resize.js";
import { snapshotWorkspaceRoute } from "./routes/sessions.snapshotWorkspace.js";
import { sessionsReplaceWorkspaceRoute } from "./routes/sessions.replaceWorkspaceRoute.js";
import { sessionsWorkspaceFileRoute } from "./routes/sessions.workspaceFileRoute.js";
import { heartbeatSessionRoute } from "./routes/sessions.heartbeat.js";
import { activeSessionsRoute } from "./routes/sessions.active.js";
import { reattachAdminSessionRoute } from "./routes/sessions.admin.reattach.js";
import { validateBuildJobRoute } from "./routes/build.jobs.validate.js";
import { executeBuildDependencyLockBootstrapRoute } from "./routes/build.jobs.dependencyLockBootstrap.js";
import { exportRuntimeDependencyRoute } from "./routes/build.jobs.runtimeDependencyExport.js";
import { executeBuildProductionRoute, guardDetachedWorkerBody, readWorkerProgressRoute, executeBuildVerificationMigrationRoute, executeBuildVerificationRuntimeRoute, executeBuildVerificationCompilerRoute, executeBuildDevelopmentMigrationRoute } from "./routes/build.jobs.productionBuild.js";
import { startBuildPreviewOperationRoute, statusBuildPreviewOperationRoute, cancelBuildPreviewOperationRoute } from "./routes/build.previews.operations.js";
import { syncBuildPreviewRoute } from "./routes/build.previews.sync.js";
import { updateTanstackDevelopmentPreviewRoute } from "./routes/build.previews.developmentUpdate.js";
import { readTanstackDevelopmentPreviewProgress } from "./routes/build.previews.developmentProgress.js";
import { startTanstackDevelopmentPreviewRoute } from "./routes/build.previews.developmentStart.js";
import { capturePreviewThumbnailRoute } from "./routes/build.previews.thumbnail.js";
import { fetchNativeDevelopmentApplicationRoute } from "./routes/build.previews.developmentNativeFetch.js";
import { issueTanstackDevelopmentHmrTicketRoute } from "./routes/build.previews.developmentHmrTicket.js";
import { fetchBuildPreviewRoute } from "./routes/build.previews.fetch.js";
import { proxyFetchBuildPreviewRoute } from "./routes/build.previews.proxyFetch.js";
import { resolveBuildPreviewCapabilityRoute } from "./routes/build.previews.resolveCapability.js";
import { cancelBuildPreviewRoute } from "./routes/build.previews.cancel.js";
import { drainBuildProjectPreviewsRoute, releaseBuildProjectPreviewDrainRoute } from "./routes/build.previews.projectDrain.js";
import { learningWorkspaceCleanupSnapshot } from "./services/workspace/cleanupWorkspace.js";
import { learningSessionTeardownCount } from "./services/docker/killSession.js";
import { learningVerifierSnapshot } from "./services/execution/adminFilesystemEvidence.js";
import { adminLabSwitchStatus } from "./services/execution/learningAdminSwitch.js";
import { learningReleaseAdmission } from "./services/sessions/learningReleaseAdmission.js";
import { getSessionStats } from "./services/sessions/sessionStore.js";
import { env } from "./lib/env.js";
import {
  getDirectoryUsage,
  getRunnerFilesystemCapacity,
} from "./services/workspace/workspacePolicy.js";
import { previewObservability } from "./services/build/previewObservability.js";
import { sharedFullStackPreviews } from "./services/build/sharedPreviewRegistry.js";
import { sharedPreviewStartCoordinator } from "./services/build/sharedPreviewRuntimeState.js";
import { previewDependencyLayerStore } from "./services/build/previewDependencyLayerStore.js";
import { zoeBuildBootstrapQueueSnapshot, zoeBuildBuildCapacitySnapshot, zoeBuildProductionBodiesActive } from "./services/build/zoeBuildBuildCapacity.js";
import { assertZoebuildPreviewAdmissionOpen, isZoebuildPreviewMaintenanceRequested } from "./services/build/zoebuildPreviewAdmission.js";
import { createPreviewMaintenanceDrainer } from "./services/build/previewMaintenanceDrain.js";

function zoebuildDeploymentSnapshot() {
  let admissionOpen = false;
  try { assertZoebuildPreviewAdmissionOpen(); admissionOpen = true; } catch { /* fail closed */ }
  const lifecycle = previewObservability.snapshot();
  return {
    admissionOpen,
    build: zoeBuildBuildCapacitySnapshot(),
    bootstrapQueue: zoeBuildBootstrapQueueSnapshot(),
    previews: sharedFullStackPreviews.snapshot(),
    previewStartQueue: sharedPreviewStartCoordinator.snapshot(),
    operationsActive: lifecycle.operations.active,
    nativeStartupActive: lifecycle.nativeStartup.active,
    dockerExecActive: lifecycle.dockerExec.active,
    transportRequestsActive: lifecycle.transportRequests.active,
  };
}

const drainMaintenancePreview=createPreviewMaintenanceDrainer({
  registry:sharedFullStackPreviews,
  fenceClosed:()=>process.env.RUNNER_EXECUTION_POOL==="zoebuild"&&isZoebuildPreviewMaintenanceRequested(),
  otherWorkIdle:()=>{
    const d=zoebuildDeploymentSnapshot(),s=getSessionStats();
    return !d.admissionOpen && d.build.active===0 && zoeBuildProductionBodiesActive()===0 && d.bootstrapQueue.activeMs===0 &&
      d.bootstrapQueue.duplicateKeys===0 && d.bootstrapQueue.waiting===0 &&
      d.previewStartQueue.admitted===0 && d.operationsActive===0 && d.nativeStartupActive===0 &&
      d.dockerExecActive===0 && d.transportRequestsActive===0 && s.active===0 && s.pendingStartsGlobal===0;
  },
});

export const app = express();

async function zoeBuildPreviewMetricsSnapshot() {
  const leases = sharedFullStackPreviews.snapshot();
  const lifecycle = previewObservability.snapshot();
  const dependencyLayerStorage = await previewDependencyLayerStore.storageSnapshot();
  return {
    resources: {
      active: leases.active,
      starting: lifecycle.operations.active,
      closing: leases.closing,
      quarantined: leases.quarantined,
    },
    leases,
    startQueue: sharedPreviewStartCoordinator.snapshot(),
    lifecycle,
    dependencyBootstrapQueue: zoeBuildBootstrapQueueSnapshot(),
    dependencyLayers: {
      ...previewDependencyLayerStore.snapshot(),
      storage: dependencyLayerStorage,
    },
    containerResources: {
      available: false,
      reason: "not_polled_to_avoid_preview_overhead",
    },
  } as const;
}

app.disable("x-powered-by");
app.set("trust proxy", 1);

// Public container healthcheck. It reveals no sensitive state and must return exact 200.
app.get("/healthz", (_req, res) => {
  res.status(200).json({ ok: true });
});

app.use(executionPoolGuard);
app.use(requireServiceAuth);

// Reject unauthenticated and wrong-pool requests before buffering JSON bodies.
// Use the canonical transport budget; the public health endpoint needs no body.
const parseRunnerJson = express.json({ limit: BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES });
const parseDetachedWorker = express.raw({type:DETACHED_WORKER_CONTENT_TYPE,limit:BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES,inflate:false});

// Keep the exact production route ahead of the global parser. Its residency
// permit covers both parsing and the awaited handler, including hydration.
app.post("/build/jobs/production-build", guardDetachedWorkerBody,
  withProductionBodyAdmission(parseRunnerJson, parseDetachedWorker, executeBuildProductionRoute));
app.use(parseRunnerJson);

// Only the existing deployment operator inside this Runner may request a
// maintenance drain. Never trust forwarded IP, user identity, or body IDs.
app.post("/build/previews/maintenance-drain", async (req,res)=>{
  if(process.env.RUNNER_EXECUTION_POOL!=="zoebuild" ||
      !["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress??"") ||
      req.header("x-actor-key")!=="operator:zoebuild-deployment-v1")
    return res.status(403).json({ok:false});
  res.setHeader("Cache-Control","no-store");
  try{return res.status(200).json({ok:true,...await drainMaintenancePreview()});}
  catch{return res.status(503).json({ok:false,code:"PREVIEW_MAINTENANCE_CLEANUP_FAILED"});}
});

// Existing browser relays must not keep a closed gate busy. Cancellation,
// operation status, and the project drain/release authority remain available.
app.use("/build/previews",(req,res,next)=>{
  if(process.env.RUNNER_EXECUTION_POOL==="zoebuild" &&
      /^\/[^/]+\/(?:sync|development-update|development-native-fetch|thumbnail|development-hmr-ticket|fetch|proxy-fetch|resolve-capability)\/?$/i.test(req.path) &&
      isZoebuildPreviewMaintenanceRequested()){
    res.setHeader("Retry-After","5");
    return res.status(503).json({ok:false,code:"PREVIEW_MAINTENANCE"});
  }
  next();
});

// Authenticated healthcheck for Caddy/smoke tests.
app.get("/health", (req, res) => {
  const stats = getSessionStats();
  const learningOperator = process.env.RUNNER_EXECUTION_POOL === "zoeskoul-learning" &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
    req.header("x-actor-key") === "operator:learning-deployment-v1";
  if (learningOperator) res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ ok: true, observedAt: Date.now(), stats,
    ...(learningOperator ? {learningRelease: learningReleaseAdmission.snapshot(stats),
      learningReleaseWork: {schema: 1, ...learningWorkspaceCleanupSnapshot(), ...learningVerifierSnapshot(),
        sessionTeardowns: learningSessionTeardownCount(), adminEnabled: adminLabSwitchStatus().enabled,
        // Detached durable reservations require their own restart qualification.
        unifiedConfigured: process.env.ZOESKOUL_LEARNING_UNIFIED_RESERVATION_ROOT !== undefined ||
          process.env.ZOESKOUL_LEARNING_UNIFIED_DETACHED_DEV === "true"}} : {}),
    ...(process.env.RUNNER_EXECUTION_POOL === "zoebuild" ? {zoebuildDeployment: zoebuildDeploymentSnapshot()} : {}),
  });
});

app.get("/metrics", async (_req, res) => {
  try {
    const [workspace, filesystem] = await Promise.all([
      getDirectoryUsage(env.workspaceRoot, {
        maxBytes: env.maxWorkspaceRootBytes,
        maxEntries: env.maxRuntimeEntries * env.maxConcurrentGlobal,
      }),
      getRunnerFilesystemCapacity(env.workspaceRoot),
    ]);

    res.status(200).json({
      ok: true,
      stats: getSessionStats(),
      storage: {
        workspaceBytes: workspace.bytes,
        workspaceEntries: workspace.entries,
        maxWorkspaceRootBytes: env.maxWorkspaceRootBytes,
        filesystem,
      },
      zoeBuildPreview: await zoeBuildPreviewMetricsSnapshot(),
    });
  } catch {
    res.status(200).json({
      ok: true,
      stats: getSessionStats(),
      storage: {
        error: "workspace_metrics_unavailable",
      },
      zoeBuildPreview: {
        available: false,
        reason: "preview_metrics_unavailable",
      },
    });
  }
});

app.post("/build/jobs/validate", validateBuildJobRoute);
app.post("/build/jobs/dependency-lock-bootstrap", executeBuildDependencyLockBootstrapRoute);
// Other explicitly scoped detached endpoints retain their existing admission.
app.post("/build/jobs/verification-migration", guardDetachedWorkerBody,
  parseDetachedWorker);
app.post("/build/jobs/verification-migration", executeBuildVerificationMigrationRoute);
app.post("/build/jobs/development-migration", guardDetachedWorkerBody,
  parseDetachedWorker);
app.post("/build/jobs/development-migration", executeBuildDevelopmentMigrationRoute);
app.post("/build/jobs/verification-compile", guardDetachedWorkerBody,
  parseDetachedWorker);
app.post("/build/jobs/verification-compile", executeBuildVerificationCompilerRoute);
app.post("/build/jobs/verification-runtime", guardDetachedWorkerBody,
  parseDetachedWorker);
app.post("/build/jobs/verification-runtime", executeBuildVerificationRuntimeRoute);
app.post("/build/jobs/production-build/progress", readWorkerProgressRoute);
app.post("/build/jobs/production-build/dependencies", exportRuntimeDependencyRoute);
app.post("/build/previews/owner-sessions", ownerPreviewSessionsRoute);
app.post("/build/previews/operations/start", startBuildPreviewOperationRoute);
app.post("/build/previews/operations/:operationId/status", statusBuildPreviewOperationRoute);
app.post("/build/previews/operations/:operationId/cancel", cancelBuildPreviewOperationRoute);
// Phase 4D: private authenticated startup, disabled by default and never
// served by immutable capability proxy routes.
app.post("/build/previews/development/start", startTanstackDevelopmentPreviewRoute);
app.post("/build/previews/development/progress", readTanstackDevelopmentPreviewProgress);
app.post("/build/previews/:previewId/sync", syncBuildPreviewRoute);
// Phase 4C: disabled-by-default, service-authenticated development update gate.
// Immutable preview synchronization is unchanged; this endpoint cannot start leases.
app.post("/build/previews/:previewId/development-update", updateTanstackDevelopmentPreviewRoute);
// Phase 4E2: owner-only, read-only development fetch. Never a bearer capability.
app.post("/build/previews/:previewId/development-native-fetch", fetchNativeDevelopmentApplicationRoute);
app.post("/build/previews/:previewId/thumbnail", capturePreviewThumbnailRoute);
// Service-only, one-use HMR ticket issuance. The browser has no Runner secret.
app.post("/build/previews/:previewId/development-hmr-ticket", issueTanstackDevelopmentHmrTicketRoute);
app.post("/build/previews/:previewId/fetch", fetchBuildPreviewRoute);
app.post("/build/previews/:previewId/proxy-fetch", proxyFetchBuildPreviewRoute);
app.post("/build/previews/:previewId/resolve-capability", resolveBuildPreviewCapabilityRoute);
app.post("/build/previews/:previewId/cancel", cancelBuildPreviewRoute);
app.post("/build/previews/project/drain", drainBuildProjectPreviewsRoute);
app.post("/build/previews/project/release", releaseBuildProjectPreviewDrainRoute);
app.post("/sessions/ide/claim", claimLearningIdeWindowRoute);
app.post("/sessions/start", startSessionRoute);
app.post("/sessions/admin/start", startAdminSessionRoute);
app.post("/sessions/admin/verify-filesystem", verifyAdminFilesystemRoute);
app.post("/sessions/admin/revoke", revokeAdminSessionsRoute);
app.post("/sessions/admin/control", adminLabControlRoute);
app.post("/sessions/admin/control/status", adminLabControlStatusRoute);
// Register BEFORE any workspace/file route. No container-root to host-file bridge.
app.use("/sessions/:sessionId/snapshot-workspace", blockAdminWorkspaceApis);
app.use("/sessions/:sessionId/replace-workspace", blockAdminWorkspaceApis);
app.use("/sessions/:sessionId/files", blockAdminWorkspaceApis);
app.post("/sessions/active", activeSessionsRoute);
app.post("/sessions/:sessionId/admin/reattach", reattachAdminSessionRoute);
app.post("/sessions/:sessionId/input", inputSessionRoute);
app.post("/sessions/:sessionId/resize", resizeSessionRoute);
app.post("/sessions/:sessionId/cancel", cancelSessionRoute);
app.post("/sessions/:sessionId/heartbeat", heartbeatSessionRoute);
app.get("/sessions/:sessionId/stream", streamSessionRoute);
app.post("/sessions/:sessionId/snapshot-workspace", snapshotWorkspaceRoute);
// V6A: internal opt-in file operations, not yet used by the IDE.
app.post("/sessions/:sessionId/files/operation", sessionsWorkspaceFileRoute);
app.post(
  "/sessions/:sessionId/replace-workspace",
  sessionsReplaceWorkspaceRoute,
);
