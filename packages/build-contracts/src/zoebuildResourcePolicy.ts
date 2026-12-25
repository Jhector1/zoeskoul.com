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
  sourceMediaDeadlineMs: 120_000,
  imageDimension: 16_384,
  rasterProcessingPixels: 16_000_000,
  pngInflatedBytes: 64 * 1024 * 1024 + 16_384,
  localVariantPixels: 80_000_000,
  videoDurationMs: 10 * 60 * 1_000,
  optimizationVideoMs: 11_000,
  altTextChars: 300,
  originalPartBytes: 16 * 1024 * 1024,
  originalMaxParts: 10_000,
  shopifyPublishBytes: 20 * 1024 * 1024,
} as const);

/** Metadata may describe streamed private originals larger than a buffered request.
 * Receipts retain the existing narrower generated-video client boundary.
 * New buffered ingestion uses the stricter origin-specific provider or upload
 * budget; do not use metadata admission to authorize new buffered writes. */
export function isZoeBuildMediaByteLengthAllowed(input: Readonly<{
  kind: unknown; origin: unknown; visibility: unknown; mimeType: unknown; byteLength: unknown;
}>, lane: "metadata" | "receipt" | "buffered-image" | "buffered-video" = "metadata"): boolean {
  const {kind, origin, visibility, mimeType, byteLength} = input;
  if (typeof byteLength !== "number" || !Number.isSafeInteger(byteLength) || byteLength < 1) return false;
  if (lane === "buffered-image") return kind === "image" && byteLength <= (origin === "generated" ? ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes : ZOEBUILD_MEDIA_LIMITS.imageBytes);
  if (lane === "buffered-video") return kind === "video" && visibility === "private" && mimeType === "video/mp4" &&
    ((origin === "generated" && byteLength <= ZOEBUILD_MEDIA_LIMITS.generatedVideoBytes) ||
     (origin === "uploaded" && byteLength <= ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes));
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
export const ZOEBUILD_PREVIEW_RETENTION = Object.freeze({
  developmentIdleMs: 30 * 60_000,
  immutableIdleMs: 10 * 60_000,
  developmentHardMs: 12 * 60 * 60_000,
  immutableHardMs: 60 * 60_000,
  sweepIntervalMs: 60_000,
} as const);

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
