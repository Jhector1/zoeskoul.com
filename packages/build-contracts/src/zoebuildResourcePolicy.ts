/** ZoeBuild timing authority, in milliseconds unless explicitly named Seconds.
 * Idle, absolute, admission, transport and cleanup budgets are distinct.
 * Do not apply these policies to ZoeSkoul's educational execution pool. */
const retention = Object.freeze({
  developmentIdleMs: 30 * 60_000, immutableIdleMs: 10 * 60_000,
  developmentHardMs: 12 * 60 * 60_000, immutableHardMs: 60 * 60_000,
  sweepIntervalMs: 60_000,
});
const grantIdleMs = 30 * 60_000;
const grantRenewGraceMs = 10 * 60_000;
const grantTouchMarginMs = 60_000;
const grantReuseMarginMs = 60_000;
const rendererBaseSeconds = 70;
const rendererStepSeconds = 3;
const rendererHostGraceMs = 15_000;
const thumbnailWindowMs = 40_000;
const rendererCleanupMs = 10_000;
const thumbnailRunnerTransportGraceMs = 5_000;
const thumbnailWebFinalizeGraceMs = 5_000;
const thumbnailBrowserGraceMs = 5_000;
const thumbnailIngressReplyGraceMs = 2_000;
const thumbnailRunnerRequestMs = thumbnailWindowMs + rendererCleanupMs + thumbnailRunnerTransportGraceMs;
const thumbnailWebRequestMs = thumbnailRunnerRequestMs + thumbnailWebFinalizeGraceMs;
const hmrHealthFetchMs = 8_000;
const hmrHealthBridgeGraceMs = 2_000;
const hmrRelayConnectMs = 7_000;
const hmrBrowserConnectGraceMs = 1_000;
const hmrRenewAfterMs = 65_000;
const hmrRotationGraceMs = 35_000;
const nativeHttpExecutionMs = 20_000;
const nativeHttpReplyGraceMs = 2_000;
const nativeHttpRunnerMs = nativeHttpExecutionMs + nativeHttpReplyGraceMs;
const nativeHttpWebGraceMs = 2_000;
const sourceMediaDeadlineMs = 120_000;
const publicationAuthorityHttpMs = 8_000;
const publicationAuthorityCheckGraceMs = 500;
const publicationAuthorityHandshakeMs = 12_000;
const databaseProbeConnectMs = 2_500;
const databaseProbeQueryMs = 2_500;
const databaseProbeReplyGraceMs = 2_000;
const publicationDatabaseConnectGraceMs = 1_000;
const publicationDatabaseConnectMs = publicationAuthorityHandshakeMs + publicationDatabaseConnectGraceMs;
const verificationReplyGraceMs = 2_000;
const replacementReadRequestMs = 15_000;
const replacementReadTransportGraceMs = 2_000;
export const ZOEBUILD_TIMING = Object.freeze({
  executorImages: Object.freeze({inventorySeconds: 60, registrySeconds: 60, pullSeconds: 1_200}),
  nativeHttp: Object.freeze({executionMs: nativeHttpExecutionMs, replyGraceMs: nativeHttpReplyGraceMs,
    runnerMs: nativeHttpRunnerMs, webGraceMs: nativeHttpWebGraceMs,
    webMs: nativeHttpRunnerMs + nativeHttpWebGraceMs, socketIdleMs: 15_000}),
  httpWorker: Object.freeze({attachDeadlineMs: 24_000, requestDeadlineMs: 24_000,
    expiredReplyGraceMs: 24_000, rpcSessionLifetimeMs: 30 * 60_000}),
  storage: Object.freeze({r2RequestMs:30_000, r2MinimumRequestMs:1_000, r2MaximumRequestMs:120_000, sourceMediaDeadlineMs}),
  databaseProbe: Object.freeze({publicationAuthorityHttpMs, publicationAuthorityCheckGraceMs,
    publicationAuthorityCheckMs:publicationAuthorityHttpMs+publicationAuthorityCheckGraceMs, publicationAuthorityHandshakeMs,
    connectMs:databaseProbeConnectMs, queryMs:databaseProbeQueryMs, replyGraceMs:databaseProbeReplyGraceMs,
    workerMs:databaseProbeConnectMs+databaseProbeQueryMs+databaseProbeReplyGraceMs,
    publicationConnectGraceMs:publicationDatabaseConnectGraceMs, publicationConnectMs:publicationDatabaseConnectMs,
    publicationWorkerMs:publicationDatabaseConnectMs+databaseProbeQueryMs+databaseProbeReplyGraceMs}),
  privateVerification: Object.freeze({replyGraceMs:verificationReplyGraceMs,
    compiledAssetMs:20_000, browserRequestMs:15_000, privateApiMs:18_000,
    browserWorkerMaxMs:20_000, privateApiWorkerMaxMs:20_000, rpcSessionRequestMs:20_000,
    listenerProbeMaxMs:1_000, listenerReplyGraceMs:2_000}),
  retention,
  authorization: Object.freeze({grantIdleMs, grantAbsoluteMs: 12 * 60 * 60_000,
    grantRenewGraceMs, grantRenewMs: grantIdleMs - grantRenewGraceMs,
    grantTouchMarginMs, grantTouchThresholdMs: grantIdleMs - grantTouchMarginMs,
    grantReuseMarginMs, grantCheckMs: 10_000, admissionChallengeMs: 30_000, readTokenMs: 120_000,
    navigationTicketMs: 60_000}),
  hmr: Object.freeze({ticketTtlMs: 20_000, relayConnectMs: hmrRelayConnectMs,
    browserConnectGraceMs: hmrBrowserConnectGraceMs,
    browserConnectMs: hmrRelayConnectMs + hmrBrowserConnectGraceMs,
    renewAfterMs: hmrRenewAfterMs, rotationGraceMs: hmrRotationGraceMs,
    maxConnectionMs: hmrRenewAfterMs + hmrRotationGraceMs,
    privateHandshakeMs: 5_000, privateIoPollMs: 2_000, privateFrameAssemblyMs: 5_000,
    relayRevisionPollMs: 500, gatewayHeartbeatMs: 20_000,
    reconnectNoticeMs: 1_200, bindMs: 15_000, healthIntervalMs: 30_000,
    healthFetchMs: hmrHealthFetchMs, healthBridgeGraceMs: hmrHealthBridgeGraceMs, healthBridgeMs: hmrHealthFetchMs + hmrHealthBridgeGraceMs,
    healthMaxFailures: 2, documentOfferMs: 5_000,
    activeHealthIdleMs: 5 * 60_000, maxRecoveryFailures: 3,
    recoveryBaseMs: 250, recoveryMaxMs: 1_500}),
  startup: Object.freeze({readyDeadlineMs: 60_000, probeIntervalMs: 800,
    queueWaitMs: 75_000, bootstrapQueueWaitMs: 30_000,
    documentAckMs: 20_000, originProvisionDeadlineMs: 120_000,
    originProvisionPollMs: 1_500, progressPollMs: 750, progressPollMaxMs: 5_000,
    progressRequestMs: 3_000, progressMaxFailures: 4}),
  recovery: Object.freeze({lifecycleMaxFailures: 3, handoffBaseMs: 1_000,
    handoffMaxMs: 8_000, admissionMaxAttempts: 3, admissionMaxOverride: 5,
    admissionDelayBaseMs: 250, admissionDelayMaxMs: 1_500, maintenancePollMs: 5_000,
    capacityMaxAttempts: 40, capacityBaseMs: 5_000, capacityMaxMs: 30_000,
    capacityJitterMs: 5_000, capacityQueueTtlMs: 75_000}),
  renderer: Object.freeze({thumbnailWindowMs, cleanupMs: rendererCleanupMs, cleanupForceAfterMs: 2_000, cleanupPollMs: 250, slotWaitMs: 50_000,
    slotPollMs: 100, verificationBaseSeconds: rendererBaseSeconds,
    verificationStepSeconds: rendererStepSeconds, verificationHostGraceMs: rendererHostGraceMs,
    verificationHostBaseMs: rendererBaseSeconds * 1_000 + rendererHostGraceMs,
    verificationHostStepMs: rendererStepSeconds * 1_000,
    checkTimeoutMs: 2_500, statefulAssertionSeconds: 20,
    preHandshakeAlarmSeconds: 45, debugAlarmSeconds: 230, debugWindowMs: 240_000}),
  thumbnail: Object.freeze({initialDelayMs: 12_000, interactionQuietMs: 30_000,
    runnerTransportGraceMs: thumbnailRunnerTransportGraceMs, runnerRequestMs: thumbnailRunnerRequestMs,
    webFinalizeGraceMs: thumbnailWebFinalizeGraceMs, webRequestMs: thumbnailWebRequestMs,
    ingressReplyGraceMs: thumbnailIngressReplyGraceMs, ingressIdleMs: thumbnailWebRequestMs + thumbnailIngressReplyGraceMs,
    browserGraceMs: thumbnailBrowserGraceMs, browserRequestMs: thumbnailWebRequestMs + thumbnailBrowserGraceMs,
    retryDelaysMs: Object.freeze([8_000, 20_000] as const)}),
  replacementRead: Object.freeze({initialStatusMs: 3_000, activeStatusMs: 5_000,
    activityMs: 10_000, idleActivityMs: 30_000, requestMs: replacementReadRequestMs,
    serverRequestMs: replacementReadRequestMs-replacementReadTransportGraceMs, transportGraceMs: replacementReadTransportGraceMs,
    retryBaseMs: 5_000, retryMaxMs: 60_000, maxConsecutiveFailures: 5,
    maxRetryAfterMs: 5 * 60_000}),
});
/** Numeric equality alone is not a reason to merge unrelated security or
 * transport deadlines. Validate only required operational relationships. */
type NumericPolicy<T> = T extends number ? number : { readonly [K in keyof T]: NumericPolicy<T[K]> };
export function assertZoeBuildTimingPolicy(p: NumericPolicy<typeof ZOEBUILD_TIMING> = ZOEBUILD_TIMING): void {
  const {retention:r, authorization:a, hmr:h, startup:s, recovery:c, renderer:v, thumbnail:t, replacementRead:m, nativeHttp:n, storage:storage, databaseProbe:d, privateVerification:q}=p;
  const valid=(x:unknown):boolean=>typeof x==="number"?Number.isSafeInteger(x)&&x>0:
    !!x&&typeof x==="object"&&Object.values(x).every(valid);
  if (!valid(p) || !(r.sweepIntervalMs<r.immutableIdleMs && r.immutableIdleMs<r.immutableHardMs && r.developmentIdleMs<r.developmentHardMs) ||
      !(a.grantRenewMs+a.grantRenewGraceMs===a.grantIdleMs && a.grantRenewMs+a.grantCheckMs<a.grantIdleMs && a.grantIdleMs<a.grantAbsoluteMs && a.grantTouchThresholdMs+a.grantTouchMarginMs===a.grantIdleMs && a.grantReuseMarginMs<a.grantIdleMs) ||
      !(h.relayConnectMs<h.browserConnectMs && h.browserConnectMs<h.ticketTtlMs && h.renewAfterMs+h.browserConnectMs<h.maxConnectionMs && h.maxConnectionMs===h.renewAfterMs+h.rotationGraceMs && h.healthBridgeMs===h.healthFetchMs+h.healthBridgeGraceMs && h.healthBridgeMs<h.healthIntervalMs) ||
      !(h.privateIoPollMs<h.privateFrameAssemblyMs && h.privateHandshakeMs<h.relayConnectMs &&
        h.privateFrameAssemblyMs<h.gatewayHeartbeatMs && h.relayRevisionPollMs<h.privateIoPollMs &&
        h.gatewayHeartbeatMs*2<h.maxConnectionMs) ||
      !(s.probeIntervalMs<s.readyDeadlineMs && s.originProvisionPollMs<s.originProvisionDeadlineMs && s.progressPollMs<=s.progressPollMaxMs) ||
      !(c.capacityBaseMs<=c.capacityMaxMs && c.capacityMaxMs+c.capacityJitterMs<c.capacityQueueTtlMs && c.admissionMaxAttempts<=c.admissionMaxOverride) ||
      !(v.checkTimeoutMs<v.verificationStepSeconds*1_000 && v.verificationHostBaseMs===v.verificationBaseSeconds*1_000+v.verificationHostGraceMs && v.verificationHostStepMs===v.verificationStepSeconds*1_000 && v.debugAlarmSeconds*1_000<v.debugWindowMs && v.thumbnailWindowMs<v.slotWaitMs) ||
      !(v.cleanupPollMs<v.cleanupForceAfterMs && v.cleanupForceAfterMs<v.cleanupMs &&
        t.runnerRequestMs===v.thumbnailWindowMs+v.cleanupMs+t.runnerTransportGraceMs &&
        t.webRequestMs===t.runnerRequestMs+t.webFinalizeGraceMs &&
        t.ingressIdleMs===t.webRequestMs+t.ingressReplyGraceMs &&
        t.webRequestMs<t.ingressIdleMs && t.ingressIdleMs<t.browserRequestMs && t.browserRequestMs===t.webRequestMs+t.browserGraceMs) ||
      !(n.socketIdleMs<n.executionMs && n.runnerMs===n.executionMs+n.replyGraceMs && n.webMs===n.runnerMs+n.webGraceMs) ||
      !(storage.r2MinimumRequestMs<=storage.r2RequestMs && storage.r2RequestMs<=storage.r2MaximumRequestMs && storage.r2RequestMs<=storage.sourceMediaDeadlineMs) ||
      !(d.publicationAuthorityCheckMs===d.publicationAuthorityHttpMs+d.publicationAuthorityCheckGraceMs && d.publicationAuthorityCheckMs<d.publicationAuthorityHandshakeMs && d.workerMs===d.connectMs+d.queryMs+d.replyGraceMs && d.publicationConnectMs===d.publicationAuthorityHandshakeMs+d.publicationConnectGraceMs && d.publicationWorkerMs===d.publicationConnectMs+d.queryMs+d.replyGraceMs) ||
      !(q.browserRequestMs<=q.browserWorkerMaxMs && q.privateApiMs<=q.privateApiWorkerMaxMs) ||
      !(m.serverRequestMs+m.transportGraceMs===m.requestMs && m.retryBaseMs<=m.retryMaxMs && m.retryMaxMs<=m.maxRetryAfterMs && m.activityMs<=m.idleActivityMs))
    throw Error("Invalid canonical ZoeBuild timing relationships.");
}
assertZoeBuildTimingPolicy();

/** Canonical ZoeBuild resource policy shared by the IDE, source API, build
 * preparation, detached-media transport, and Runner. Keep transport overhead
 * separate from the decoded workspace budget. */
export const ZOEBUILD_PROJECT_LIMITS = Object.freeze({
  maxNodes: 15_000,
  maxFiles: 10_000,
  maxDepth: 40,
  maxWorkspaceBytes: 64 * 1024 * 1024,
  maxTextFileBytes: 8 * 1024 * 1024,
  maxBinaryFileBytes: 64 * 1024 * 1024,
  maxImportFiles: 10_000,
  maxZipBytes: 128 * 1024 * 1024,
  maxZipEntries: 20_000,
  maxZipDeclaredExpandedBytes: 512 * 1024 * 1024,
  maxZipExpansionRatio: 100,
  maxManagedBinaryFiles: 5_000,
  // Base64 expands the maximum decoded media payload by ~4/3. The extra
  // headroom covers manifest paths, checksums, and request framing.
  maxTransportBodyBytes: 96 * 1024 * 1024,
  guestWorkspace: Object.freeze({ maxWorkspaceBytes: 2*1024*1024, maxNodes: 50, maxFiles: 40, maxDepth: 8, maxFileContentBytes: 1024*1024, maxStdinBytes: 64*1024 }),
  singleFileWorkspace: Object.freeze({ maxImportFiles: 10, maxUploadFileBytes: 20*1024*1024, maxWorkspaceBytes: 32*1024*1024, maxNodes: 80, maxFiles: 60, maxDepth: 8, maxFileContentBytes: 4*1024*1024, maxStdinBytes: 256*1024 }),
  maxStdinBytes: 64*1024,
  // Live-preview deltas are intentionally narrower than complete saved-source
  // snapshots. Keep these operation-specific UX/latency bounds explicit here.
  maxLivePreviewChangedPaths: 32,
  maxLivePreviewTextFileBytes: 512 * 1024,
  maxLivePreviewTextChangeBytes: 2 * 1024 * 1024,
} as const);

/** Independent operation budgets: storage capacity is not a decode or provider limit. */
export const ZOEBUILD_MEDIA_LIMITS = Object.freeze({
  instructionChars: 8_000,
  references: 4,
  imageBytes: ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes,
  restrictedImageBytes: 20 * 1024 * 1024,
  videoBytes: 512 * 1024 * 1024,
  generatedVideoBytes: 20 * 1024 * 1024,
  optimizationBytes: 20 * 1024 * 1024,
  // Editor thumbnails are disposable bounded derivatives, never source files.
  thumbnailOutputBytes: 256 * 1024,
  thumbnailCacheBytes: 8 * 1024 * 1024,
  thumbnailCacheEntries: 128,
  // Bound mounted media rows independently of the inventory/asset quota.
  editorMediaPageRows: 40,
  thumbnailPendingJobs: 4,
  thumbnailMinAvailableMemory: 192 * 1024 * 1024,
  // Per-process delivery working-set bounds, not project admission limits.
  sourceMediaConcurrentReads: 2,
  sourceMediaChunkBytes: 64 * 1024,
  sourceMediaDeadlineMs: ZOEBUILD_TIMING.storage.sourceMediaDeadlineMs,
  imageDimension: 16_384,
  rasterProcessingPixels: 16_000_000,
  pngInflatedBytes: 64 * 1024 * 1024 + 16_384,
  localVariantPixels: 80_000_000,
  videoDurationMs: 10 * 60 * 1_000,
  optimizationVideoMs: 11_000,
  altTextChars: 300,
  originalPartBytes: 16 * 1024 * 1024,
  originalRangeBytes: 16 * 1024 * 1024,
  originalMaxParts: 10_000,
  shopifyPublishBytes: 20 * 1024 * 1024,
} as const);

/** Metadata may describe streamed private originals larger than a buffered request.
 * Receipts retain the existing narrower generated-video client boundary.
 * New buffered ingestion uses the stricter origin-specific provider or upload
 * budget; do not use metadata admission to authorize new buffered writes. */
export function isZoeBuildMediaByteLengthAllowed(input: Readonly<{
  kind: unknown; origin: unknown; visibility: unknown; mimeType: unknown; byteLength: unknown; managedOriginal?:unknown;
}>, lane: "metadata" | "receipt" | "buffered-image" | "buffered-video" = "metadata"): boolean {
  const {kind, origin, visibility, mimeType, byteLength} = input;
  if (typeof byteLength !== "number" || !Number.isSafeInteger(byteLength) || byteLength < 1) return false;
  if (lane === "buffered-image") return kind === "image" && byteLength <= (origin === "generated" ? ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes : ZOEBUILD_MEDIA_LIMITS.imageBytes);
  if (lane === "buffered-video") return kind === "video" && visibility === "private" && mimeType === "video/mp4" &&
    ((origin === "generated" && byteLength <= ZOEBUILD_MEDIA_LIMITS.generatedVideoBytes) ||
     (origin === "uploaded" && byteLength <= ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes));
  if (input.managedOriginal===true) return origin==="uploaded"&&visibility==="private"&&byteLength<=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
  if (origin === "uploaded" && (kind === "file" || kind === "video" || (kind === "image" && visibility === "private" && mimeType !== "image/avif"))) return true;
  if (kind === "image") return byteLength <= ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes;
  if (kind === "video") return byteLength <= (lane === "receipt" ? ZOEBUILD_MEDIA_LIMITS.imageBytes : ZOEBUILD_MEDIA_LIMITS.videoBytes);
  return false;
}

/** Hosted application traffic is independent of editor/source transport. */
export const ZOEBUILD_HOSTING_LIMITS = Object.freeze({
  previewRequestBytes: 256 * 1024,
  bufferedRequestBytes: 1024 * 1024,
  bufferedResponseBytes: 12 * 1024 * 1024,
  headerBytes: 16_384,
  frameBytes: 2 * 1024 * 1024,
  streamChunkBytes: 64 * 1024,
  streamRequestBytes: 64 * 1024 * 1024,
  streamResponseBytes: 128 * 1024 * 1024,
  streamSeconds: 120,
  streamIdleSeconds: 20,
  websocketSeconds: 600,
  websocketIdleSeconds: 60,
  websocketBytes: 64 * 1024 * 1024,
  // Compiled server/client artifacts and their encoded publication object.
  // The private publication smoke probe also uses the per-file byte cap.
  publicationArtifactFiles: 1_000,
  publicationArtifactFileBytes: ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes,
  publicationArtifactTotalBytes: ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes,
  publicationObjectBytes: ZOEBUILD_PROJECT_LIMITS.maxTransportBodyBytes,
} as const);
/** Runtime retention, not an HTTP deadline or a resource admission increase.
 * Immutable previews keep their existing shorter idle and hard limits. */
export const ZOEBUILD_PREVIEW_RETENTION = ZOEBUILD_TIMING.retention;

/** Private preview HTTP worker transport. The request budget is shared with
 * edge ingress; response and framing budgets remain independent of published
 * application traffic. Embedded Python consumes these values at module load. */
export const ZOEBUILD_PREVIEW_TRANSPORT_LIMITS = Object.freeze({
  requestBytes: ZOEBUILD_HOSTING_LIMITS.previewRequestBytes,
  responseBytes: 6 * 1024 * 1024,
  requestFrameBytes: 400 * 1024,
  responseFrameBytes: 9 * 1024 * 1024,
} as const);


/** Browser relay is a bounded sequential transfer, not a single allocation.
 * A complete admitted workspace/artifact plus one bounded SSR document must
 * not fail solely because its cumulative decoded bytes exceed a second quota.
 * Keep the single-frame ceiling separate: large-file streaming is a distinct
 * protocol capability and must not be simulated by growing buffered frames. */
export const ZOEBUILD_RENDERER_LIMITS = Object.freeze({
  projectThumbnailJpegBytes: 512 * 1024,
  requestFrameBytes: 720 * 1024,
  responseFrameBytes: ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseFrameBytes,
  responseBodyBytes: ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes,
  // Only an exact, verified compiled client file may use the chunk relay.
  compiledAssetBytes: ZOEBUILD_HOSTING_LIMITS.publicationArtifactFileBytes,
  // Align chunks to Base64 groups so the host can slice existing artifact data.
  compiledAssetChunkBytes: Math.floor(ZOEBUILD_HOSTING_LIMITS.streamChunkBytes / 3) * 3,
  // Stateful isolated browser RPC retains its separate mutation bound.
  statefulRequestBodyBytes: 64 * 1024,
  thumbnailRelayBytes: ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes + ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes,
  verificationRelayBytes: ZOEBUILD_HOSTING_LIMITS.publicationArtifactTotalBytes + ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes,
  maxRequests: 192,
} as const);

/** Result receipts include encoded artifact bytes. The decoded artifact limit
 * is not a valid JSON/journal limit. Keep the disk quota independently bounded. */
export const ZOEBUILD_WORKER_RESULT_LIMITS = Object.freeze({
  payloadBytes: ZOEBUILD_HOSTING_LIMITS.publicationObjectBytes,
  recordBytes: ZOEBUILD_HOSTING_LIMITS.publicationObjectBytes + 1024,
  journalBytes: 512 * 1024 * 1024,
  retainedRecords: 32,
} as const);

/** Preview admission numbers, distinct from host memory/CPU ceilings. */
export const ZOEBUILD_PREVIEW_CAPACITY = Object.freeze({
  defaultPerOwner: 2, defaultActorLimit: 4, imageMultiplier: 2, unreviewedSlots: 1,
  maxQueueEntries: 256, maxQueueEntriesPerOwner: 4, maxAdmittedStarts: 8, pendingHmrTickets: 128,
  hmrConnectionsGlobal: 32, hmrConnectionsPerPreview: 8, hmrRevisionQueueFrames: 16,
  httpWorkerActive: 6, httpWorkerQueued: 96, httpWorkerRpcSessions: 32,
});
const httpCapacity=ZOEBUILD_PREVIEW_CAPACITY;
if (![httpCapacity.defaultPerOwner,httpCapacity.defaultActorLimit,httpCapacity.imageMultiplier,
  httpCapacity.defaultPerOwner*httpCapacity.imageMultiplier].every(n=>Number.isSafeInteger(n)&&n>0))
  throw Error("Invalid ZoeBuild preview image capacity.");
if (![httpCapacity.httpWorkerActive,httpCapacity.httpWorkerQueued,httpCapacity.httpWorkerRpcSessions,
  httpCapacity.httpWorkerActive+httpCapacity.httpWorkerQueued].every(n=>Number.isSafeInteger(n)&&n>0))
  throw Error("Invalid ZoeBuild HTTP worker capacity.");
/** The existing one-shot executor is a serialized lane (not a scalable slot pool). */
export const ZOEBUILD_BUILD_CAPACITY = Object.freeze({ concurrentBuilds: 1, maxWaitingBootstraps: 3 } as const);
// FIFO bootstrap handoff and its active counter intentionally own exactly one
// executor. Scaling requires a reviewed multi-slot owner, not a numeric edit.
if (Number(ZOEBUILD_BUILD_CAPACITY.concurrentBuilds) !== 1 ||
    !Number.isSafeInteger(ZOEBUILD_BUILD_CAPACITY.maxWaitingBootstraps) ||
    ZOEBUILD_BUILD_CAPACITY.maxWaitingBootstraps < 1) throw Error("Invalid serial ZoeBuild build capacity.");
export function zoeBuildGlobalPreviewImageLimit(perOwner: number): number {
  const limit=perOwner*ZOEBUILD_PREVIEW_CAPACITY.imageMultiplier;
  if(!Number.isSafeInteger(perOwner)||perOwner<1||!Number.isSafeInteger(limit))throw Error("Invalid preview image capacity.");
  return limit;
}
