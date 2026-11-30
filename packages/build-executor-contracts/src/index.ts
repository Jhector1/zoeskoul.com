export const BUILD_EXECUTOR_PROTOCOL_VERSION = 1 as const;
/** Express and browser-facing trusted-build JSON limit. Keep both boundaries
 * identical so ZoeBuild never admits a body the Runner must reject. */
export const BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES = 8 * 1024 * 1024;

/** Internal Runner → ZoeBuild control-plane signal: never treat a TanStack
 * source replacement as an in-place React/Vite workspace sync. */
export const TANSTACK_PREVIEW_RESTART_REQUIRED = "TANSTACK_PREVIEW_RESTART_REQUIRED" as const;

export const TRUSTED_BUILD_OPERATIONS = [
  "dependency-lock-bootstrap",
  "production-build",
] as const;
export type TrustedBuildOperation = (typeof TRUSTED_BUILD_OPERATIONS)[number];

export const BUILD_EXECUTOR_LIMITS = {
  files: 300,
  fileBytes: 2 * 1024 * 1024,
  totalTextBytes: 6 * 1024 * 1024,
  idChars: 160,
  stackIdChars: 80,
  templateIdChars: 80,
} as const;

export type BuildExecutorTextFile = Readonly<{ path: string; content: string }>;
/** Hydrated binary bytes. The legacy JSON parser still admits only images;
 * detached native media uses a separate, bounded metadata envelope. */
export type BuildExecutorBinaryFile = Readonly<{
  path: string;
  encoding: "base64";
  data: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/avif" | "video/mp4";
  sizeBytes: number;
  checksum: string;
}>;
export const BUILD_EXECUTOR_BINARY_LIMITS = {
  files: 150,
  fileBytes: 5 * 1024 * 1024,
  totalBytes: 5 * 1024 * 1024,
  // Express and ZoeBuild share an 8 MiB trusted JSON boundary. Leave space
  // for protocol metadata and possible escape overhead in source strings.
  jsonBytes: BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES - 4096,
} as const;

export type DependencyLockBootstrapJobRequestV1 = Readonly<{
  protocolVersion: typeof BUILD_EXECUTOR_PROTOCOL_VERSION;
  operation: "dependency-lock-bootstrap";
  buildProjectId: string;
  sourceVersion: number;
  stackId: string;
  templateId: string;
  files: readonly BuildExecutorTextFile[];
}>;

export type ProductionBuildJobRequestV1 = Readonly<{
  protocolVersion: typeof BUILD_EXECUTOR_PROTOCOL_VERSION;
  operation: "production-build";
  buildProjectId: string;
  sourceVersion: number;
  stackId: string;
  templateId: string;
  files: readonly BuildExecutorTextFile[];
  binaryFiles?: readonly BuildExecutorBinaryFile[];
}>;

export type TrustedBuildJobRequest =
  | DependencyLockBootstrapJobRequestV1
  | ProductionBuildJobRequestV1;

export const PRODUCTION_BUILD_ARTIFACT_LIMITS = {
  files: 300,
  fileBytes: 2 * 1024 * 1024,
  totalBytes: 4 * 1024 * 1024,
} as const;

export type ProductionBuildArtifactFileV1 = Readonly<{
  path: string;
  encoding: "base64";
  data: string;
}>;

export type TrustedBuildJobValidationResponse = Readonly<{
  ok: true;
  validation: Readonly<{
    protocolVersion: typeof BUILD_EXECUTOR_PROTOCOL_VERSION;
    operation: TrustedBuildOperation;
    buildProjectId: string;
    sourceVersion: number;
    executorProfileId: string;
    outputPaths: readonly string[];
    fileCount: number;
  }>;
}>;

export class BuildExecutorContractError extends Error {
  readonly code = "BUILD_EXECUTOR_REQUEST_INVALID" as const;
  constructor(message: string) {
    super(message);
    this.name = "BuildExecutorContractError";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function boundedId(value: unknown, label: string, maxChars: number): string {
  if (typeof value !== "string") {
    throw new BuildExecutorContractError(`${label} must be a string.`);
  }
  const normalized = value.trim();
  if (!normalized || normalized.length > maxChars) {
    throw new BuildExecutorContractError(`${label} must contain 1-${maxChars} characters.`);
  }
  return normalized;
}

function safeRelativePath(value: unknown): string {
  if (typeof value !== "string") {
    throw new BuildExecutorContractError("Executor file path must be a string.");
  }
  const path = value.trim();
  if (!path || path !== value || path.startsWith("/") || path.includes("\\") || path.includes("\0")) {
    throw new BuildExecutorContractError(`Unsafe executor file path: ${JSON.stringify(value)}.`);
  }
  if (path.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new BuildExecutorContractError(`Unsafe executor file path: ${path}.`);
  }
  return path;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code < 0x80) {
      bytes += 1;
      continue;
    }

    if (code < 0x800) {
      bytes += 2;
      continue;
    }

    if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < value.length
    ) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
        continue;
      }
    }

    // Three bytes covers normal BMP code points and the replacement encoding
    // used for an unmatched UTF-16 surrogate.
    bytes += 3;
  }

  return bytes;
}

function parseFiles(
  value: unknown,
  operation: TrustedBuildOperation,
): BuildExecutorTextFile[] {
  if (!Array.isArray(value)) {
    throw new BuildExecutorContractError("Executor files must be an array.");
  }
  if (value.length === 0 || value.length > BUILD_EXECUTOR_LIMITS.files) {
    throw new BuildExecutorContractError(`Executor files must contain 1-${BUILD_EXECUTOR_LIMITS.files} entries.`);
  }

  const files: BuildExecutorTextFile[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;

  for (const raw of value) {
    const file = asRecord(raw);
    if (!file) throw new BuildExecutorContractError("Every executor file must be an object.");
    for (const key of Object.keys(file)) {
      if (key !== "path" && key !== "content") {
        throw new BuildExecutorContractError(`Unknown executor file field: ${key}.`);
      }
    }

    const path = safeRelativePath(file.path);
    const duplicateKey = path.toLocaleLowerCase();
    if (seen.has(duplicateKey)) {
      throw new BuildExecutorContractError(`Duplicate executor file path: ${path}.`);
    }
    seen.add(duplicateKey);

    if (typeof file.content !== "string") {
      throw new BuildExecutorContractError(`Executor file ${path} must contain text content.`);
    }
    const bytes = utf8ByteLength(file.content);
    if (bytes > BUILD_EXECUTOR_LIMITS.fileBytes) {
      throw new BuildExecutorContractError(`Executor file ${path} exceeds the per-file byte limit.`);
    }
    totalBytes += bytes;
    if (totalBytes > BUILD_EXECUTOR_LIMITS.totalTextBytes) {
      throw new BuildExecutorContractError("Executor workspace exceeds the trusted bootstrap byte limit.");
    }
    files.push({ path, content: file.content });
  }

  if (!files.some((file) => file.path === "package.json")) {
    throw new BuildExecutorContractError(
      "Trusted Build execution requires package.json.",
    );
  }

  const lockfile = files.find(
    (file) => file.path === "pnpm-lock.yaml",
  );

  if (
    operation === "dependency-lock-bootstrap" &&
    lockfile
  ) {
    throw new BuildExecutorContractError(
      "Dependency lock bootstrap requires pnpm-lock.yaml to be absent.",
    );
  }

  if (
    operation === "production-build" &&
    (!lockfile || !lockfile.content.trim())
  ) {
    throw new BuildExecutorContractError(
      "Production build requires a non-empty pnpm-lock.yaml.",
    );
  }

  return files;
}

const IMAGE_MIME_BY_EXTENSION: Readonly<Record<string, BuildExecutorBinaryFile["mimeType"]>> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".avif": "image/avif",
};
/** Stack-safe syntax admission for bounded binary payloads. No recursive
 * repeated capture groups: V8 can overflow on otherwise valid 5 MiB data.
 * This shared contract is browser-compatible; the trusted materializer still
 * decodes and verifies SHA-256 independently. */
export function hasValidBoundedBase64Syntax(data: string): boolean {
  if (data.length % 4 !== 0) return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return !/[^A-Za-z0-9+/]/.test(data.slice(0, data.length - padding));
}

function parseBinaryFiles(value: unknown, text: readonly BuildExecutorTextFile[]): BuildExecutorBinaryFile[] {
  if (!Array.isArray(value) || value.length > BUILD_EXECUTOR_BINARY_LIMITS.files ||
      text.length + value.length > BUILD_EXECUTOR_LIMITS.files) {
    throw new BuildExecutorContractError("Invalid trusted binary file count.");
  }
  const seen = new Set(text.map(file => file.path.toLocaleLowerCase("en-US")));
  const result: BuildExecutorBinaryFile[] = [];
  let total = 0;
  for (const raw of value) {
    const file = asRecord(raw);
    if (!file || Object.keys(file).some(key => ![
      "path", "encoding", "data", "mimeType", "sizeBytes", "checksum",
    ].includes(key))) throw new BuildExecutorContractError("Invalid trusted binary file fields.");
    const name = safeRelativePath(file.path);
    const key = name.toLocaleLowerCase("en-US");
    if (seen.has(key)) throw new BuildExecutorContractError("Duplicate trusted file path.");
    seen.add(key);
    const extension = /\.[^.\/]+$/.exec(name)?.[0]?.toLowerCase();
    const allowedMime = extension && IMAGE_MIME_BY_EXTENSION[extension];
    if (!allowedMime || file.mimeType !== allowedMime || file.encoding !== "base64" ||
        typeof file.data !== "string" || typeof file.checksum !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(file.checksum) ||
        !Number.isSafeInteger(file.sizeBytes) || Number(file.sizeBytes) < 1 ||
        Number(file.sizeBytes) > BUILD_EXECUTOR_BINARY_LIMITS.fileBytes) {
      throw new BuildExecutorContractError("Invalid trusted image metadata.");
    }
    // Length first: this must not run a regexp over an unbounded string.
    const size = Number(file.sizeBytes);
    const encodedLength = 4 * Math.ceil(size / 3);
    if (file.data.length !== encodedLength || !hasValidBoundedBase64Syntax(file.data)) {
      throw new BuildExecutorContractError("Invalid trusted image base64.");
    }
    const padding = file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0;
    if ((encodedLength / 4) * 3 - padding !== size) {
      throw new BuildExecutorContractError("Invalid trusted image length.");
    }
    total += size;
    if (total > BUILD_EXECUTOR_BINARY_LIMITS.totalBytes) {
      throw new BuildExecutorContractError("Trusted images exceed total byte limit.");
    }
    result.push({path:name,encoding:"base64",data:file.data,
      mimeType:allowedMime,sizeBytes:size,checksum:file.checksum});
  }
  return result;
}

export function parseTrustedBuildJobRequest(value: unknown): TrustedBuildJobRequest {
  const input = asRecord(value);
  if (!input) throw new BuildExecutorContractError("Trusted Build executor request must be an object.");

  const allowed = new Set([
    "protocolVersion", "operation", "buildProjectId", "sourceVersion",
    "stackId", "templateId", "files", "binaryFiles",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw new BuildExecutorContractError(`Unknown trusted Build executor field: ${key}.`);
    }
  }

  if (input.protocolVersion !== BUILD_EXECUTOR_PROTOCOL_VERSION) {
    throw new BuildExecutorContractError(`Executor protocolVersion must be ${BUILD_EXECUTOR_PROTOCOL_VERSION}.`);
  }
  if (
    input.operation !== "dependency-lock-bootstrap" &&
    input.operation !== "production-build"
  ) {
    throw new BuildExecutorContractError(
      "Trusted Build executor operation is not supported.",
    );
  }

  if (
    !Number.isSafeInteger(input.sourceVersion) ||
    Number(input.sourceVersion) < 1
  ) {
    throw new BuildExecutorContractError(
      "Executor sourceVersion must be a positive integer.",
    );
  }

  const operation = input.operation;
  const common = {
    protocolVersion: BUILD_EXECUTOR_PROTOCOL_VERSION,
    buildProjectId: boundedId(
      input.buildProjectId,
      "buildProjectId",
      BUILD_EXECUTOR_LIMITS.idChars,
    ),
    sourceVersion: Number(input.sourceVersion),
    stackId: boundedId(
      input.stackId,
      "stackId",
      BUILD_EXECUTOR_LIMITS.stackIdChars,
    ),
    templateId: boundedId(
      input.templateId,
      "templateId",
      BUILD_EXECUTOR_LIMITS.templateIdChars,
    ),
    files: parseFiles(
      input.files,
      operation,
    ),
  };

  if (operation === "dependency-lock-bootstrap") {
    if (Object.prototype.hasOwnProperty.call(input, "binaryFiles")) {
      throw new BuildExecutorContractError("Dependency bootstrap cannot transport image bytes.");
    }
    return {...common, operation};
  }
  const binaryFiles = input.binaryFiles === undefined
    ? undefined : parseBinaryFiles(input.binaryFiles, common.files);
  if (binaryFiles?.length && (input.stackId !== "tanstack-start-v1" ||
      input.templateId !== "tanstack-start-v1")) {
    throw new BuildExecutorContractError("Trusted image transport is TanStack-only.");
  }
  if (binaryFiles !== undefined && utf8ByteLength(JSON.stringify({
    ...common, operation, binaryFiles,
  })) > BUILD_EXECUTOR_BINARY_LIMITS.jsonBytes) {
    throw new BuildExecutorContractError("Trusted image request exceeds transport limit.");
  }
  return {
    ...common,
    operation: "production-build",
    ...(binaryFiles === undefined ? {} : {binaryFiles}),
  };
}

/** Detached transport uses the existing canonical workspace budget; it does
 * not change any legacy HTTP, file, or aggregate JSON admission limit. */
export const DETACHED_TANSTACK_BINARY_LIMITS = {
  ...BUILD_EXECUTOR_BINARY_LIMITS,
  totalBytes: 8 * 1024 * 1024,
} as const;
export type DetachedTanstackBinaryDescriptor = Readonly<
  Pick<BuildExecutorBinaryFile, "path" | "mimeType" | "sizeBytes" | "checksum">
>;
export type DetachedTanstackBuildRequest = Readonly<
  Omit<ProductionBuildJobRequestV1, "binaryFiles"> & {
    transport: "detached-media-v1";
    binaryManifest: readonly DetachedTanstackBinaryDescriptor[];
  }
>;

/** Metadata only. No URL, object key, grant, inline bytes, or arbitrary fields
 * can cross this boundary. Authentication and revision/candidate authorization
 * must be enforced by the service before resolving any descriptor. */
export function parseDetachedTanstackBuildRequest(value: unknown): DetachedTanstackBuildRequest {
  const input = asRecord(value);
  if (!input || input.transport !== "detached-media-v1" ||
      Object.keys(input).some(key => ![
        "transport", "protocolVersion", "operation", "buildProjectId", "sourceVersion",
        "stackId", "templateId", "files", "binaryManifest",
      ].includes(key))) throw new BuildExecutorContractError("Invalid detached media request.");
  const {transport: _transport, binaryManifest, ...source} = input;
  const base = parseTrustedBuildJobRequest(source);
  if (base.operation !== "production-build" || base.stackId !== "tanstack-start-v1" ||
      base.templateId !== "tanstack-start-v1" || !Array.isArray(binaryManifest) ||
      binaryManifest.length > DETACHED_TANSTACK_BINARY_LIMITS.files ||
      binaryManifest.length + base.files.length > BUILD_EXECUTOR_LIMITS.files)
    throw new BuildExecutorContractError("Invalid detached TanStack source.");
  const paths = new Set<string>();
  const addPath = (name: string) => {
    const folded = name.toLocaleLowerCase("en-US");
    if (name.length > 1024 || /[\x00-\x1f\x7f]/.test(name) || paths.has(folded) ||
        [...paths].some(other => other.startsWith(folded + "/") || folded.startsWith(other + "/")))
      throw new BuildExecutorContractError("Conflicting detached source path.");
    paths.add(folded);
  };
  let total = 0;
  let textBytes = 0;
  for (const file of base.files) {
    addPath(file.path);
    if (/\.(?:png|jpe?g|webp|avif|mp4)$/i.test(file.path))
      throw new BuildExecutorContractError("Unhydrated detached media source.");
    textBytes += utf8ByteLength(file.content);
  }
  const descriptors: DetachedTanstackBinaryDescriptor[] = [];
  for (const raw of binaryManifest) {
    const item = asRecord(raw);
    if (!item || Object.keys(item).some(key => !["path", "mimeType", "sizeBytes", "checksum"].includes(key)))
      throw new BuildExecutorContractError("Invalid detached media descriptor.");
    const path = safeRelativePath(item.path);
    addPath(path);
    const ext = /\.[^./]+$/.exec(path)?.[0]?.toLowerCase();
    const mime = ext === ".mp4" && path.startsWith("public/") &&
      !path.split("/").some(part => part.startsWith(".")) ? "video/mp4" :
      ext ? IMAGE_MIME_BY_EXTENSION[ext] : undefined;
    if (!mime || item.mimeType !== mime || typeof item.checksum !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(item.checksum) || !Number.isSafeInteger(item.sizeBytes) ||
        Number(item.sizeBytes) < 1 || Number(item.sizeBytes) > DETACHED_TANSTACK_BINARY_LIMITS.fileBytes)
      throw new BuildExecutorContractError("Invalid detached media metadata.");
    total += Number(item.sizeBytes);
    if (total > DETACHED_TANSTACK_BINARY_LIMITS.totalBytes ||
        textBytes + total > DETACHED_TANSTACK_BINARY_LIMITS.totalBytes)
      throw new BuildExecutorContractError("Detached source exceeds canonical workspace budget.");
    descriptors.push({path, mimeType:mime, sizeBytes:Number(item.sizeBytes), checksum:item.checksum});
  }
  const {binaryFiles: _binaries, ...textSource} = base;
  const result: DetachedTanstackBuildRequest = {...textSource, transport:"detached-media-v1", binaryManifest:descriptors};
  if (utf8ByteLength(JSON.stringify(result)) > DETACHED_TANSTACK_BINARY_LIMITS.jsonBytes)
    throw new BuildExecutorContractError("Detached source exceeds metadata transport limit.");
  return result;
}

/** Split an already hydrated, trusted candidate without retaining media in the
 * wire JSON. The resolver must independently verify exact bytes before use. */
export function splitDetachedTanstackBuildRequest(source: ProductionBuildJobRequestV1): Readonly<{
  request: DetachedTanstackBuildRequest;
  binaryFiles: readonly BuildExecutorBinaryFile[];
}> {
  const {binaryFiles = [], ...text} = source;
  const request = parseDetachedTanstackBuildRequest({...text, transport:"detached-media-v1",
    binaryManifest:binaryFiles.map(({path,mimeType,sizeBytes,checksum})=>({path,mimeType,sizeBytes,checksum}))});
  const validated = binaryFiles.map((file, index) => {
    const meta = request.binaryManifest[index]!;
    if (file.encoding !== "base64" || typeof file.data !== "string" ||
        file.data.length !== 4 * Math.ceil(meta.sizeBytes / 3) || !hasValidBoundedBase64Syntax(file.data) ||
        file.data.length / 4 * 3 - (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0) !== meta.sizeBytes)
      throw new BuildExecutorContractError("Invalid detached media data.");
    return {...meta, encoding:"base64" as const, data:file.data};
  });
  return {request,binaryFiles:validated};
}

/** Private, service-authenticated Worker request framing. The complete frame
 * (four-byte big-endian manifest length, UTF-8 JSON, ordered raw binary bytes)
 * remains subject to the existing 8 MiB HTTP limit. No compression or URLs. */
export const DETACHED_WORKER_CONTENT_TYPE = "application/vnd.zoebuild.worker-source-v1";
export function encodeDetachedWorkerFrame(input: DetachedTanstackBuildRequest,
  binary: readonly Uint8Array[]): Uint8Array {
  const request = parseDetachedTanstackBuildRequest(input);
  const metadata = new TextEncoder().encode(JSON.stringify(request));
  if (!request.binaryManifest.length || binary.length !== request.binaryManifest.length ||
      binary.some((bytes,i)=>!(bytes instanceof Uint8Array) || bytes.byteLength !== request.binaryManifest[i]?.sizeBytes))
    throw new BuildExecutorContractError("Invalid detached Worker binary frame.");
  const total = 4 + metadata.byteLength + binary.reduce((sum,bytes)=>sum+bytes.byteLength,0);
  if (total > BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES)
    throw new BuildExecutorContractError("Detached Worker frame exceeds HTTP limit.");
  const frame = new Uint8Array(total);
  new DataView(frame.buffer).setUint32(0,metadata.byteLength);
  frame.set(metadata,4);
  let offset = 4 + metadata.byteLength;
  for (const bytes of binary) { frame.set(bytes,offset); offset += bytes.byteLength; }
  return frame;
}

export function decodeDetachedWorkerFrame(frame: Uint8Array): Readonly<{
  request: DetachedTanstackBuildRequest; binary: readonly Uint8Array[];
}> {
  if (!(frame instanceof Uint8Array) || frame.byteLength < 5 || frame.byteLength > BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES)
    throw new BuildExecutorContractError("Invalid detached Worker frame size.");
  const length = new DataView(frame.buffer,frame.byteOffset,frame.byteLength).getUint32(0);
  if (length < 1 || length > DETACHED_TANSTACK_BINARY_LIMITS.jsonBytes || length > frame.byteLength - 4)
    throw new BuildExecutorContractError("Invalid detached Worker manifest length.");
  let manifest: unknown;
  try { manifest = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(frame.subarray(4,4+length))); }
  catch { throw new BuildExecutorContractError("Invalid detached Worker manifest."); }
  const request = parseDetachedTanstackBuildRequest(manifest);
  let offset = 4 + length;
  if (!request.binaryManifest.length || request.binaryManifest.reduce((sum,file)=>sum+file.sizeBytes,offset) !== frame.byteLength)
    throw new BuildExecutorContractError("Invalid detached Worker binary length.");
  const binary = request.binaryManifest.map(file=>{
    const bytes = frame.subarray(offset,offset+file.sizeBytes); offset+=file.sizeBytes; return bytes;
  });
  return {request,binary};
}

/** Existing inline admission is authoritative; a detached-capable caller may
 * select the framed lane only for a binary-bearing source rejected by it. */
export function requiresDetachedWorkerTransport(source: ProductionBuildJobRequestV1): boolean {
  if (!source.binaryFiles?.length) return false;
  try { parseTrustedBuildJobRequest(source); return false; }
  catch (error) { if (error instanceof BuildExecutorContractError) return true; throw error; }
}

export type DependencyLockBootstrapExecutionResponseV1 = Readonly<{
  ok: true;
  result: Readonly<{
    protocolVersion: typeof BUILD_EXECUTOR_PROTOCOL_VERSION;
    operation: "dependency-lock-bootstrap";
    buildProjectId: string;
    sourceVersion: number;
    output: Readonly<{
      path: "pnpm-lock.yaml";
      content: string;
    }>;
  }>;
}>;


export type ProductionBuildExecutionResponseV1 = Readonly<{
  ok: true;
  result: Readonly<{
    protocolVersion: typeof BUILD_EXECUTOR_PROTOCOL_VERSION;
    operation: "production-build";
    buildProjectId: string;
    sourceVersion: number;
    artifact: Readonly<{
      type: "static-directory";
      outputPath: "dist";
      totalBytes: number;
      sha256: string;
      files: readonly ProductionBuildArtifactFileV1[];
    }>;
  }>;
}>;

/** Canonical isolated TanStack Worker output limits, shared by Runner and control plane.
 * Worker bundles are executable server and client outputs, never static-directory artifacts. */
export const TANSTACK_WORKER_ARTIFACT_LIMITS = {
  files: 1000,
  fileBytes: 12 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
} as const;

export type TanstackWorkerArtifactV1 = Readonly<{
  type: "worker-bundle";
  serverOutputPath: "dist/server";
  assetsOutputPath: "dist/client";
  entrypoint: "index.js";
  sha256: string;
  totalBytes: number;
  files: readonly Readonly<{
    path: string;
    encoding: "base64";
    data: string;
  }>[];
}>;

/** HTTP-only smoke evidence, independent of browser hydration or publishing. */
export type TanstackWorkerRuntimeSmokeV1 = Readonly<{
  state:"passed"; artifactSha256:string; homeStatus:200; healthStatus:200; verifiedClientAssets:2;
}> | Readonly<{
  state:"failed"; artifactSha256:string;
  stage:"configuration"|"startup"|"ssr"|"health"|"client-assets";
}>;

/** Trusted Runner transport response; publication and save are separate operations. */
export type TanstackWorkerBuildExecutionResponseV1 = Readonly<{
  ok: true;
  result: Readonly<{
    protocolVersion: typeof BUILD_EXECUTOR_PROTOCOL_VERSION;
    operation: "production-build";
    buildProjectId: string;
    sourceVersion: number;
    snapshotSha256?: string;
    artifact: TanstackWorkerArtifactV1;
    runtimeSmoke?: TanstackWorkerRuntimeSmokeV1;
  }>;
}>;

export { classifyTanstackPreviewTransition, isTanstackLiveSourcePath, isTanstackLivePublicImagePath, isTanstackLiveBinaryPath, tanstackLiveRootImageMimeType } from "./tanstackLivePreviewTransition";
export type { TanstackPreviewTransition, TanstackPreviewLeaseMode, TanstackPreviewTransitionReason } from "./tanstackLivePreviewTransition";

export { PROJECT_THUMBNAIL_MAX_BYTES, assertProjectThumbnailJpeg } from "./projectThumbnail";

export { observeReleaseFlags, validateFlagSnapshot, projectReleaseFlags, releaseFeatureFlags, classifyReleaseFlag } from "./releaseFeatureFlags";
export type { FlagSnapshot, FlagRow, FlagService } from "./releaseFeatureFlags";
