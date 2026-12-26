export {firstInvalidImportedJson} from "@zoeskoul/build-contracts";
export * from "./standaloneRenderSmoke";
import {PROJECT_THUMBNAIL_MAX_BYTES,assertBrowserDebugJpeg} from "./projectThumbnail";
import {parseBrowserFunctionalChecks,type BrowserFunctionalChecks,type BrowserFunctionalEvidence,type BrowserCheckStep,type BrowserFailureObservation,parseBrowserFailureObservation} from "./browserFunctionalChecks";
export {parseBrowserFunctionalChecks,isBrowserCheckRoute,BROWSER_CHECK_MAX_STEPS,parseBrowserFailureObservation} from "./browserFunctionalChecks";
export type {BrowserFunctionalChecks,BrowserFunctionalEvidence,BrowserCheckStep,BrowserFailureObservation} from "./browserFunctionalChecks";
export * from "./workerProgress";
export {standaloneVerificationEvidenceMode} from "./standaloneVerificationEvidenceMode";
export const BUILD_EXECUTOR_PROTOCOL_VERSION = 1 as const;
export { ZOEBUILD_PROJECT_LIMITS, ZOEBUILD_HOSTING_LIMITS, ZOEBUILD_PREVIEW_TRANSPORT_LIMITS, ZOEBUILD_PREVIEW_RETENTION, ZOEBUILD_RENDERER_LIMITS, ZOEBUILD_WORKER_RESULT_LIMITS } from "./zoebuildResourcePolicy";
import { ZOEBUILD_PROJECT_LIMITS, ZOEBUILD_HOSTING_LIMITS } from "./zoebuildResourcePolicy";

/** Shared browser/Runner ingress bound derived from the canonical policy. */
export const BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES = ZOEBUILD_PROJECT_LIMITS.maxTransportBodyBytes;

/** Internal Runner → ZoeBuild control-plane signal: never treat a TanStack
 * source replacement as an in-place React/Vite workspace sync. */
export const TANSTACK_PREVIEW_RESTART_REQUIRED = "TANSTACK_PREVIEW_RESTART_REQUIRED" as const;

export const TRUSTED_BUILD_OPERATIONS = [
  "dependency-lock-bootstrap",
  "production-build",
] as const;
export type TrustedBuildOperation = (typeof TRUSTED_BUILD_OPERATIONS)[number];

export const BUILD_EXECUTOR_LIMITS = {
  files: ZOEBUILD_PROJECT_LIMITS.maxFiles,
  fileBytes: ZOEBUILD_PROJECT_LIMITS.maxTextFileBytes,
  totalTextBytes: ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes,
  idChars: 160,
  stackIdChars: 80,
  templateIdChars: 80,
} as const;

export type BuildExecutorTextFile = Readonly<{ path: string; content: string }>;
/** Hydrated binary bytes. The legacy JSON parser still admits only images;
 * detached native media uses a separate, bounded metadata envelope. */
import {detachedNativeAvMime,type NativeAvMime} from "@zoeskoul/build-contracts";
export {WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION,NATIVE_AV_MIME_BY_EXTENSION,isNativeAvMime,detachedNativeAvMime,nativeAvMimeForExtension,NATIVE_AV_DECODE_PROFILES,ZOEBUILD_NATIVE_AV_DECODE_LIMITS} from "@zoeskoul/build-contracts";
export type {NativeAvMime,NativeAvDecodeProfile} from "@zoeskoul/build-contracts";
import {websitePassiveAssetMime,type WebsitePassiveAssetMime} from "@zoeskoul/build-contracts";
export {websitePassiveAssetMime,isWebsitePassiveAssetMime,hasPdfHeader,WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION} from "@zoeskoul/build-contracts";
export type BuildExecutorBinaryFile = Readonly<{
  path: string;
  encoding: "base64";
  data: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/avif" | NativeAvMime | WebsitePassiveAssetMime;
  sizeBytes: number;
  checksum: string;
}>;
export const BUILD_EXECUTOR_BINARY_LIMITS = {
  files: ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles,
  fileBytes: ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes,
  totalBytes: ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes,
  // Base64 expansion and protocol metadata must fit inside the shared 96 MiB
  // transport boundary while decoded workspace bytes remain capped at 64 MiB.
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
  /** Trusted candidate verification only; never a browser-supplied save claim. */
  browserChecks?: BrowserFunctionalChecks;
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
  constructor(message: string, readonly mediaIssue?: Readonly<{descriptorIndex:number;reason:"extension"|"mime"|"checksum"|"size"}>) {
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
      throw new BuildExecutorContractError("Executor workspace exceeds the canonical workspace byte limit.");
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
 * repeated capture groups: V8 can overflow on otherwise valid 64 MiB data.
 * This shared contract is browser-compatible; the trusted materializer still
 * decodes and verifies SHA-256 independently. */
export function hasValidBoundedBase64Syntax(data: string): boolean {
  if (data.length % 4 !== 0) return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return !/[^A-Za-z0-9+/]/.test(data.slice(0, data.length - padding));
}

/** Legacy inline and detached inventory share the same passive asset policy.
 * Native AV remains detached-only. Existing live mutation rules are unchanged. */
export function trustedInlineBinaryMime(path:string):BuildExecutorBinaryFile["mimeType"]|undefined {
  const ext=/\.[^./]+$/.exec(path)?.[0]?.toLowerCase();
  return websitePassiveAssetMime(path)??(ext?IMAGE_MIME_BY_EXTENSION[ext]:undefined);
}
export function isPublicMediaQuery(search:string){
  // Compare the original wire search, before URLSearchParams can turn a
  // bare flag into an empty value. q has exactly one admitted spelling.
  return search===""||search==="?q="||/^\?(?:v|t|version|cache)=[a-zA-Z0-9._-]{1,128}$/.test(search);
}
/** Single decoding boundary for passive public media. Never normalize a
 * module transform, endpoint, encoded separator or traversal into a static read. */
export function publicMediaResource(relative:string){
  if(!relative.startsWith("media/")||relative.length>4096)return null;
  const raw=relative.split("?",1)[0]!;
  if(!isPublicMediaQuery(relative.slice(raw.length)))return null;
  try{
    const parts=raw.split("/").map(part=>decodeURIComponent(part));
    if(parts.some(p=>!p||p.startsWith(".")||/[\x00-\x1f\x7f%?#:\\/]/.test(p)))return null;
    const path=parts.join("/");
    const mime=detachedNativeAvMime("public/"+path)??trustedInlineBinaryMime("public/"+path);
    if(!mime||! /^(image|audio|video|font)\//.test(mime))return null;
    return {path,mime,wire:parts.map(p=>encodeURIComponent(p)).join("/")};
  }catch{return null;}
}

/** Operator evidence only. Never log arbitrary request URLs, tokens, or keys. */
export function publicResourceEvidence(relative:string){
  const raw=relative.split(/[?#]/,1)[0]!;
  const resource=publicMediaResource(raw);
  const path=resource?.path??raw;
  const safe=/^(?:media|assets)\/[a-zA-Z0-9_ .@/-]{1,220}\.[a-zA-Z0-9]{1,8}$/.test(path)&&
    path.split("/").every(p=>p&&!p.startsWith("."));
  return {path:safe?"/"+path:"[redacted]",category:resource?.mime.split("/")[0]??(/\.m?js$/i.test(path)?"script":/\.css$/i.test(path)?"stylesheet":"other")};
}

/** Execution-only inventory. Editor references are never sufficient here.
 * Public files retain exact names in dist/client, unlike imported modules. */
export function publicMediaInventory(source:Pick<ProductionBuildJobRequestV1,"files"|"binaryFiles">){
  const media=new Map<string,BuildExecutorBinaryFile>();
  for(const file of source.binaryFiles??[]){
    if(!file.path.startsWith("public/"))continue;
    const url=file.path.slice("public".length);
    if(media.has(url)||safeRelativePath(file.path)!==file.path||file.path.split("/").some(part=>!part||part.startsWith("."))||
       (detachedNativeAvMime(file.path)??trustedInlineBinaryMime(file.path))!==file.mimeType||
       file.encoding!=="base64"||!Number.isSafeInteger(file.sizeBytes)||file.sizeBytes<1||
       typeof file.data!=="string"||file.data.length!==4*Math.ceil(file.sizeBytes/3)||!/^sha256:[0-9a-f]{64}$/.test(file.checksum))
      throw new BuildExecutorContractError("Invalid public media identity.");
    media.set(url,file);
  }
  // Source text (even a quoted URL) cannot establish which files execute.
  // Only the admitted manifest defines required materialization and output.
  return media;
}
function parseBinaryFiles(value: unknown, text: readonly BuildExecutorTextFile[]): BuildExecutorBinaryFile[] {
  if (!Array.isArray(value) || value.length > BUILD_EXECUTOR_BINARY_LIMITS.files ||
      text.length + value.length > BUILD_EXECUTOR_LIMITS.files) {
    throw new BuildExecutorContractError("Invalid trusted binary file count.");
  }
  const seen = new Set(text.map(file => file.path.toLocaleLowerCase("en-US")));
  const result: BuildExecutorBinaryFile[] = [];
  let total = 0;
  let workspaceTotal = text.reduce((sum, file) => sum + utf8ByteLength(file.content), 0);
  for (const raw of value) {
    const file = asRecord(raw);
    if (!file || Object.keys(file).some(key => ![
      "path", "encoding", "data", "mimeType", "sizeBytes", "checksum",
    ].includes(key))) throw new BuildExecutorContractError("Invalid trusted binary file fields.");
    const name = safeRelativePath(file.path);
    const key = name.toLocaleLowerCase("en-US");
    if (seen.has(key)) throw new BuildExecutorContractError("Duplicate trusted file path.");
    seen.add(key);
    const allowedMime = trustedInlineBinaryMime(name);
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
    workspaceTotal += size;
    if (total > BUILD_EXECUTOR_BINARY_LIMITS.totalBytes ||
        workspaceTotal > ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes) {
      throw new BuildExecutorContractError("Trusted media exceeds the canonical workspace byte limit.");
    }
    result.push({path:name,encoding:"base64",data:file.data,
      mimeType:allowedMime,sizeBytes:size,checksum:file.checksum});
  }
  return result;
}

export function parseTrustedBuildJobRequest(value: unknown, allowUncommitted = false): TrustedBuildJobRequest {
  const input = asRecord(value);
  if (!input) throw new BuildExecutorContractError("Trusted Build executor request must be an object.");

  const allowed = new Set([
    "protocolVersion", "operation", "buildProjectId", "sourceVersion",
    "stackId", "templateId", "files", "binaryFiles", "browserChecks",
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
    Number(input.sourceVersion) < (allowUncommitted ? 0 : 1)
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
    if (Object.prototype.hasOwnProperty.call(input, "binaryFiles") || input.browserChecks!==undefined) {
      throw new BuildExecutorContractError("Dependency bootstrap cannot transport image bytes.");
    }
    return {...common, operation};
  }
  let browserChecks:BrowserFunctionalChecks|undefined;
  if(input.browserChecks!==undefined){
    if(input.stackId!=="tanstack-start-v1"||input.templateId!=="tanstack-start-v1")throw new BuildExecutorContractError("Functional verification requires TanStack.");
    try {browserChecks=parseBrowserFunctionalChecks(input.browserChecks);}catch{throw new BuildExecutorContractError("Invalid functional browser checks.");}
  }
  const binaryFiles = input.binaryFiles === undefined
    ? undefined : parseBinaryFiles(input.binaryFiles, common.files);
  if (binaryFiles?.length && (input.stackId !== "tanstack-start-v1" ||
      input.templateId !== "tanstack-start-v1")) {
    throw new BuildExecutorContractError("Trusted image transport is TanStack-only.");
  }
  if (binaryFiles !== undefined && utf8ByteLength(JSON.stringify({
    ...common, operation, binaryFiles, ...(browserChecks?{browserChecks}:{}),
  })) > BUILD_EXECUTOR_BINARY_LIMITS.jsonBytes) {
    throw new BuildExecutorContractError("Trusted image request exceeds transport limit.");
  }
  return {
    ...common,
    operation: "production-build",
    ...(binaryFiles === undefined ? {} : {binaryFiles}),
    ...(browserChecks?{browserChecks}:{}),
  };
}

/** Detached media uses the same canonical file/count/workspace budget as the
 * source workspace. Transport framing is bounded separately by the shared
 * HTTP body limit above. */
export const DETACHED_TANSTACK_BINARY_LIMITS = BUILD_EXECUTOR_BINARY_LIMITS;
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
export function parseDetachedTanstackBuildRequest(value: unknown, allowUncommitted = false): DetachedTanstackBuildRequest {
  const input = asRecord(value);
  if (!input || input.transport !== "detached-media-v1" ||
      Object.keys(input).some(key => ![
        "transport", "protocolVersion", "operation", "buildProjectId", "sourceVersion",
        "stackId", "templateId", "files", "binaryManifest", "browserChecks",
      ].includes(key))) throw new BuildExecutorContractError("Invalid detached media request.");
  const {transport: _transport, binaryManifest, ...source} = input;
  const base = parseTrustedBuildJobRequest(source, allowUncommitted);
  if (base.operation !== "production-build" || base.stackId !== "tanstack-start-v1" ||
      base.templateId !== "tanstack-start-v1" || !Array.isArray(binaryManifest) ||
      binaryManifest.length > DETACHED_TANSTACK_BINARY_LIMITS.files ||
      binaryManifest.length + base.files.length > BUILD_EXECUTOR_LIMITS.files)
    throw new BuildExecutorContractError("Invalid detached TanStack source.");
  const paths = new Set<string>();
  const addPath = (name: string) => {
    const folded = name.toLocaleLowerCase("en-US");
    if (name.length > 1024 || /[\x00-\x1f\x7f]/.test(name) || paths.has(folded))
      throw new BuildExecutorContractError("Conflicting detached source path.");
    paths.add(folded);
  };
  let total = 0;
  let textBytes = 0;
  for (const file of base.files) {
    addPath(file.path);
    if (trustedInlineBinaryMime(file.path) || /\.(?:mp4|webm|mp3|m4a|wav|ogg|oga|aac|flac)$/i.test(file.path))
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
    const mime = detachedNativeAvMime(path) ?? trustedInlineBinaryMime(path);
    const reason = !mime ? "extension" : item.mimeType !== mime ? "mime" :
      typeof item.checksum !== "string" || !/^sha256:[a-f0-9]{64}$/.test(item.checksum) ? "checksum" :
      !Number.isSafeInteger(item.sizeBytes) || Number(item.sizeBytes) < 1 || Number(item.sizeBytes) > DETACHED_TANSTACK_BINARY_LIMITS.fileBytes ? "size" : undefined;
    if (reason || !mime || typeof item.checksum !== "string") throw new BuildExecutorContractError("Invalid detached media metadata.",{descriptorIndex:descriptors.length+1,reason:reason??"extension"});
    total += Number(item.sizeBytes);
    if (total > DETACHED_TANSTACK_BINARY_LIMITS.totalBytes ||
        textBytes + total > DETACHED_TANSTACK_BINARY_LIMITS.totalBytes)
      throw new BuildExecutorContractError("Detached source exceeds canonical workspace budget.");
    descriptors.push({path, mimeType:mime, sizeBytes:Number(item.sizeBytes), checksum:item.checksum});
  }
  // Check every ancestor against the complete path set, independent of input
  // ordering. Avoid a quadratic scan of all prior paths for large projects.
  for (const path of paths) {
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
      if (paths.has(path.slice(0, i)))
        throw new BuildExecutorContractError("Conflicting detached source path.");
    }
  }
  const {binaryFiles: _binaries, ...textSource} = base;
  const result: DetachedTanstackBuildRequest = {...textSource, transport:"detached-media-v1", binaryManifest:descriptors};
  if (utf8ByteLength(JSON.stringify(result)) > DETACHED_TANSTACK_BINARY_LIMITS.jsonBytes)
    throw new BuildExecutorContractError("Detached source exceeds metadata transport limit.");
  return result;
}

/** Split an already hydrated, trusted candidate without retaining media in the
 * wire JSON. The resolver must independently verify exact bytes before use. */
export function splitDetachedTanstackBuildRequest(source: ProductionBuildJobRequestV1, allowUncommitted = false): Readonly<{
  request: DetachedTanstackBuildRequest;
  binaryFiles: readonly BuildExecutorBinaryFile[];
}> {
  const {binaryFiles = [], ...text} = source;
  const request = parseDetachedTanstackBuildRequest({...text, transport:"detached-media-v1",
    binaryManifest:binaryFiles.map(({path,mimeType,sizeBytes,checksum})=>({path,mimeType,sizeBytes,checksum}))}, allowUncommitted);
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
 * remains subject to the shared canonical transport limit. No compression or URLs. */
export const DETACHED_WORKER_CONTENT_TYPE = "application/vnd.zoebuild.worker-source-v1";
export function encodeDetachedWorkerFrame(input: DetachedTanstackBuildRequest,
  binary: readonly Uint8Array[], allowUncommitted = false): Uint8Array {
  const request = parseDetachedTanstackBuildRequest(input, allowUncommitted);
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

export function decodeDetachedWorkerFrame(frame: Uint8Array, allowUncommitted = false): Readonly<{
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
  const request = parseDetachedTanstackBuildRequest(manifest, allowUncommitted);
  let offset = 4 + length;
  if (!request.binaryManifest.length || request.binaryManifest.reduce((sum,file)=>sum+file.sizeBytes,offset) !== frame.byteLength)
    throw new BuildExecutorContractError("Invalid detached Worker binary length.");
  const binary = request.binaryManifest.map(file=>{
    const bytes = frame.subarray(offset,offset+file.sizeBytes); offset+=file.sizeBytes; return bytes;
  });
  return {request,binary};
}

/** Development migration uses the same bounded Worker body transport. The opaque
 * signed authority is separate from candidate source and is never a file/header. */
export function isDevelopmentMigrationTransportTicket(ticket:unknown):ticket is string {
  return typeof ticket==="string"&&ticket.length<=256*1024&&/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(ticket);
}
export function encodeDevelopmentMigrationFrame(ticket:string,source:Uint8Array):ArrayBuffer {
  if(!isDevelopmentMigrationTransportTicket(ticket)||!(source instanceof Uint8Array)||source.byteLength<5||4+ticket.length+source.byteLength>BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES)
    throw new BuildExecutorContractError("Invalid development migration frame.");
  const token=new TextEncoder().encode(ticket),body=new ArrayBuffer(4+token.byteLength+source.byteLength),bytes=new Uint8Array(body);
  new DataView(body).setUint32(0,token.byteLength);bytes.set(token,4);bytes.set(source,4+token.byteLength);return body;
}
export function decodeDevelopmentMigrationFrame(frame:Uint8Array):Readonly<{ticket:string;source:Uint8Array}> {
  if(!(frame instanceof Uint8Array)||frame.byteLength<10||frame.byteLength>BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES)
    throw new BuildExecutorContractError("Invalid development migration frame.");
  const size=new DataView(frame.buffer,frame.byteOffset,frame.byteLength).getUint32(0);
  if(size<1||size>256*1024||size>frame.byteLength-9)throw new BuildExecutorContractError("Invalid development migration frame.");
  const ticket=new TextDecoder("utf-8",{fatal:true}).decode(frame.subarray(4,4+size));
  if(!isDevelopmentMigrationTransportTicket(ticket)||ticket.length!==size)throw new BuildExecutorContractError("Invalid development migration authority.");
  return {ticket,source:frame.subarray(4+size)};
}
export function parseDevelopmentMigrationEnvelope(value:unknown):Readonly<{ticket:string;request:ProductionBuildJobRequestV1}> {
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==2)throw new BuildExecutorContractError("Invalid development migration envelope.");
  const v=value as Record<string,unknown>;
  if(!isDevelopmentMigrationTransportTicket(v.ticket))throw new BuildExecutorContractError("Invalid development migration authority.");
  const request=parseTrustedBuildJobRequest(v.request, true);
  if(request.operation!=="production-build"||request.browserChecks!==undefined)throw new BuildExecutorContractError("Invalid development migration source.");
  return {ticket:v.ticket,request};
}

/** Existing inline admission is authoritative; a detached-capable caller may
 * select the framed lane only for a binary-bearing source rejected by it. */
export function requiresDetachedWorkerTransport(source: ProductionBuildJobRequestV1, allowUncommitted = false): boolean {
  if (!source.binaryFiles?.length) return false;
  try { parseTrustedBuildJobRequest(source, allowUncommitted); return false; }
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
 * Node server bundles are executable server and client outputs, never static-directory artifacts. */
export const TANSTACK_WORKER_ARTIFACT_LIMITS = {
  files: ZOEBUILD_HOSTING_LIMITS.publicationArtifactFiles,
  fileBytes: ZOEBUILD_HOSTING_LIMITS.publicationArtifactFileBytes,
  totalBytes: ZOEBUILD_HOSTING_LIMITS.publicationArtifactTotalBytes,
} as const;

export type TanstackWorkerArtifactV1 = Readonly<{
  type: "node-server-bundle";
  serverOutputPath: "dist/server";
  assetsOutputPath: "dist/client";
  entrypoint: "server.js";
  sha256: string;
  totalBytes: number;
  files: readonly Readonly<{
    path: string;
    encoding: "base64";
    data: string;
  }>[];
}>;

/** Bounded SSR evidence; never includes application HTML, logs or error text. */
export type TanstackWorkerSsrDiagnosticV1 = Readonly<{
  code: "SSR_HTTP_STATUS"; status: number;
}> | Readonly<{
  code: "SSR_CONTENT_TYPE" | "SSR_DOCUMENT_TOO_LARGE" | "SSR_DOCUMENT_INCOMPLETE";
}> | Readonly<{
  code: "SSR_TRANSPORT_FAILURE";
  stage: "docker_exec_create" | "docker_exec_attach" | "queue_capacity" | "worker_protocol" | "loopback_connection" |
    "vite_request" | "vite_response" | "deadline" | "unknown";
}>;

/** Artifact-bound HTTP smoke, with optional isolated browser smoke evidence. Neither is functional or publishing acceptance. */
export const TANSTACK_WORKER_BROWSER_DIAGNOSTICS = [
  "BROWSER_PAGE_EXCEPTION",
  "BROWSER_HYDRATION_MISMATCH",
  "BROWSER_EXTERNAL_RESOURCE_BLOCKED",
  "BROWSER_REQUEST_POLICY_BLOCKED",
  "BROWSER_POLICY_NAVIGATION",
  "BROWSER_POLICY_METHOD",
  "BROWSER_POLICY_ENDPOINT",
  "BROWSER_POLICY_REQUEST_SHAPE",
  "BROWSER_RESOURCE_UNAVAILABLE",
  "BROWSER_RESOURCE_CONTENT_TYPE",
  "BROWSER_RELAY_FAILURE",
  "BROWSER_WEBSOCKET_BLOCKED",
  "BROWSER_NAVIGATION_UNVERIFIED",
  "BROWSER_DOCUMENT_INCOMPLETE",
  "BROWSER_FUNCTIONAL_STEP_FAILED",
  "BROWSER_RENDERER_BUSY",
  "BROWSER_RENDERER_UNAVAILABLE",
  "BROWSER_VERIFICATION_DEADLINE",
] as const;
export type TanstackWorkerBrowserDiagnosticV1 = typeof TANSTACK_WORKER_BROWSER_DIAGNOSTICS[number];
export function isTanstackWorkerBrowserDiagnostic(value: unknown): value is TanstackWorkerBrowserDiagnosticV1 {
  return typeof value === "string" && TANSTACK_WORKER_BROWSER_DIAGNOSTICS.some(code => code === value);
}

/** Closed health observations; never include application response bodies. */
export const TANSTACK_WORKER_HEALTH_DIAGNOSTICS = [
  "HEALTH_ENDPOINT_NOT_FOUND", "HEALTH_ENDPOINT_SERVER_ERROR", "HEALTH_ENDPOINT_STATUS",
  "HEALTH_ENDPOINT_CONTENT_TYPE", "HEALTH_ENDPOINT_PAYLOAD_INVALID", "HEALTH_DATABASE_UNCONFIRMED",
  "HEALTH_SSR_UNCONFIRMED", "HEALTH_TRANSPORT_UNCONFIRMED", "HEALTH_TRANSPORT_BUSY", "HEALTH_TRANSPORT_DOCKER_UNAVAILABLE",
] as const;
export type TanstackWorkerHealthDiagnosticV1 = typeof TANSTACK_WORKER_HEALTH_DIAGNOSTICS[number];
export function isTanstackWorkerHealthDiagnostic(value:unknown):value is TanstackWorkerHealthDiagnosticV1 {
  return typeof value==="string" && TANSTACK_WORKER_HEALTH_DIAGNOSTICS.some(code=>code===value);
}

const healthTypes=["application/json","text/html","text/plain","application/problem+json","other","missing"] as const;
export type HealthHttpEvidence=Readonly<{
  method:"GET"; route:"/api/health"; ssrPassed:true; status:number;
  contentType:typeof healthTypes[number]; redirect:"none"|"same-origin"|"external"|"unknown";
  // A response proves the app was reached. Middleware may have answered
  // before the registered handler, so never infer handler execution.
  applicationReached:true; handler:"unconfirmed";
}>;
export function healthHttpEvidence(status:number,mime:string|undefined,redirect:unknown):HealthHttpEvidence {
  const media=mime?.split(";")[0]?.trim().toLowerCase();
  const contentType=media?healthTypes.find(t=>t===media&&t!=="missing")??"other":"missing";
  return {method:"GET",route:"/api/health",ssrPassed:true,status,contentType,applicationReached:true,handler:"unconfirmed",
    redirect:status<300||status>=400?"none":redirect==="same-origin"||redirect==="external"?redirect:"unknown"};
}
export function healthHttpFailure(e:HealthHttpEvidence):TanstackWorkerHealthDiagnosticV1 {
  if(e.status!==200)return e.status===404?"HEALTH_ENDPOINT_NOT_FOUND":e.status>=500?"HEALTH_ENDPOINT_SERVER_ERROR":"HEALTH_ENDPOINT_STATUS";
  return e.contentType==="application/json"?"HEALTH_ENDPOINT_PAYLOAD_INVALID":"HEALTH_ENDPOINT_CONTENT_TYPE";
}
export function isHealthHttpEvidence(value:unknown,code:unknown):value is HealthHttpEvidence {
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const v=value as HealthHttpEvidence;
  if(!Number.isInteger(v.status)||v.status<200||v.status>599||!healthTypes.includes(v.contentType))return false;
  const expected=healthHttpEvidence(v.status,v.contentType==="missing"?undefined:v.contentType,v.redirect);
  return Object.keys(v).length===Object.keys(expected).length &&
    Object.entries(expected).every(([key,item])=>v[key as keyof HealthHttpEvidence]===item) && healthHttpFailure(expected)===code;
}

/** Disjoint development-only transport cursors. Never a CodeProject version,
 * save target, build admission or publication identity. The durable execution
 * maps each cursor to a private checkpoint and an exact source base. */
export const WORKING_PREVIEW_MIN = 1_000_000_000;
export function isWorkingPreviewCursor(value:unknown):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=WORKING_PREVIEW_MIN&&value<=2_147_483_647;
}
export function previewHeadSupersedes(previous:number,next:number){
  return previous>next&&isWorkingPreviewCursor(previous)===isWorkingPreviewCursor(next);
}

export const SOURCE_VERIFICATION_POLICY = "v16d.3d.1" as const;
export type SourceVerificationOutcome = "verified" | "saved-with-warnings" | "verification-blocked";
export type MissingPassiveResource = Readonly<{
  path:string; category:string; stage:"missing-source-asset"|"absent-from-artifact"; artifactMember:false;
}>;
/** Generated only by the trusted host, never accepted from renderer frames. */
export type BrowserQualityEvidence = Readonly<{
  policy:typeof SOURCE_VERIFICATION_POLICY; homeStatus:200; healthStatus:200; verifiedClientAssets:2;
  complete:false; missing:readonly MissingPassiveResource[]; temporaryHostFailure?:"engine-503";
}>;
export function missingPassiveResource(relative:string,stage:MissingPassiveResource["stage"]):MissingPassiveResource|null {
  const resource=publicMediaResource(relative);
  if(!resource)return null;
  const detail=publicResourceEvidence(resource.path);
  return detail.path==="/"+resource.path?{...detail,stage,artifactMember:false}:null;
}
export function isBrowserQualityEvidence(value:unknown,code:unknown):value is BrowserQualityEvidence {
  const v=value as BrowserQualityEvidence;
  if(!v||typeof v!=="object"||Object.keys(v).sort().join(",")!==
     "complete,healthStatus,homeStatus,missing,policy,"+(code==="BROWSER_RENDERER_UNAVAILABLE"?"temporaryHostFailure,":"")+"verifiedClientAssets"||
    v.policy!==SOURCE_VERIFICATION_POLICY||v.complete!==false||v.homeStatus!==200||v.healthStatus!==200||v.verifiedClientAssets!==2||
    !Array.isArray(v.missing)||v.missing.length>32)return false;
  if(code==="BROWSER_RENDERER_UNAVAILABLE")return v.temporaryHostFailure==="engine-503"&&!v.missing.length;
  if(code==="BROWSER_RENDERER_BUSY")return !v.missing.length;
  return code==="BROWSER_RESOURCE_UNAVAILABLE"&&v.missing.length>0&&v.missing.every(m=>{
    if(!m||typeof m.path!=="string"||m.path.length>240||m.artifactMember!==false||
       !["missing-source-asset","absent-from-artifact"].includes(m.stage)||
       Object.keys(m).sort().join(",")!=="artifactMember,category,path,stage")return false;
    const expected=missingPassiveResource(m.path.slice(1),m.stage);
    return !!expected&&expected.path===m.path&&expected.category===m.category;
  });
}
export type TanstackWorkerRuntimeSmokeV1 = Readonly<{
  state:"passed"; artifactSha256:string; homeStatus:200; healthStatus:200; verifiedClientAssets:2;
  browserSmoke?:"passed";
  functionalVerification?:Extract<BrowserFunctionalEvidence,{stepsPassed:number}>;
}> | Readonly<{
  state:"failed"; artifactSha256:string;
  stage:"configuration"|"startup"|"ssr"|"health"|"client-assets"|"browser";
  /** Only an actual HTTP 500 returned by the isolated home request. */
  homeStatus?:500;
  /** Additional bounded evidence for SSR failures other than a confirmed HTTP 500. */
  ssrDiagnostic?:TanstackWorkerSsrDiagnosticV1;
  healthDiagnostic?:TanstackWorkerHealthDiagnosticV1;
  healthHttp?:HealthHttpEvidence;
  /** Closed observations from the isolated renderer; not all are source defects. */
  browserDiagnostic?:TanstackWorkerBrowserDiagnosticV1;
  browserQuality?:BrowserQualityEvidence;
  functionalVerification?:Extract<BrowserFunctionalEvidence,{failedStep:number}>;
}>;

/** A completed compiler receipt is not terminal if the trusted renderer was
 * unavailable. Both the durable result journal and control plane use this
 * closed classification; application failures and policy denials are not retried. */
export function classifyTanstackBrowserHostRecovery(smoke:unknown):"temporary-capacity"|"recoverable-infrastructure"|null {
  if(!smoke||typeof smoke!=="object"||Array.isArray(smoke))return null;
  const value=smoke as Record<string,unknown>;
  if(value.state!=="failed"||value.stage!=="browser")return null;
  if(value.browserDiagnostic==="BROWSER_RENDERER_BUSY")return "temporary-capacity";
  if(value.browserDiagnostic==="BROWSER_RENDERER_UNAVAILABLE"||value.browserDiagnostic==="BROWSER_VERIFICATION_DEADLINE")return "recoverable-infrastructure";
  return null;
}

/** Shared retry classification for trusted runtime receipts, not source repair. */
export function classifyTanstackRuntimeHostRecovery(smoke:unknown):"temporary-capacity"|"recoverable-infrastructure"|null {
  const browser=classifyTanstackBrowserHostRecovery(smoke);
  if(browser)return browser;
  if(!smoke||typeof smoke!=="object"||Array.isArray(smoke))return null;
  const value=smoke as Record<string,unknown>;
  if(value.state!=="failed")return null;
  if(value.stage==="health"){
    if(isHealthHttpEvidence(value.healthHttp,value.healthDiagnostic)){
      if(value.healthHttp.status===429)return "temporary-capacity";
      if([408,502,503,504].includes(value.healthHttp.status))return "recoverable-infrastructure";
    }
    if(value.healthDiagnostic==="HEALTH_TRANSPORT_UNCONFIRMED")return "recoverable-infrastructure";
    if(value.healthDiagnostic==="HEALTH_TRANSPORT_BUSY")return "temporary-capacity";
    if(value.healthDiagnostic==="HEALTH_TRANSPORT_DOCKER_UNAVAILABLE")return "recoverable-infrastructure";
  }
  if(value.stage==="ssr"&&value.ssrDiagnostic&&typeof value.ssrDiagnostic==="object"&&!Array.isArray(value.ssrDiagnostic)){
    const d=value.ssrDiagnostic as Record<string,unknown>;
    if(d.code==="SSR_TRANSPORT_FAILURE"){
      if(d.stage==="queue_capacity")return "temporary-capacity";
      if(d.stage==="docker_exec_create"||d.stage==="docker_exec_attach")return "recoverable-infrastructure";
    }
  }
  return null;
}

/** Portable full-byte identity of an exact dependency tree used by the isolated runtime. */
export type RuntimeDependencyTreeV1 = Readonly<{
  format: "zoebuild-dependency-tree-v1";
  treeSha256: string;
  treeBytes: number;
  treeEntries: number;
}>;
export type RuntimeDependencyReceiptV1 = RuntimeDependencyTreeV1 & Readonly<{
  layerKey: string;
  runtimeImageId: string;
  packageSha256: string;
  lockSha256: string;
  snapshotSha256: string;
  artifactSha256: string;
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
    runtimeDependencies?: RuntimeDependencyReceiptV1;
    dependencyExportTicket?: Readonly<{expiresAtMs:number;signature:string}>;
  }>;
}>;

export { classifyTanstackPreviewTransition, isTanstackLiveSourcePath, isTanstackLivePublicImagePath, isTanstackLiveBinaryPath, tanstackLiveRootImageMimeType } from "./tanstackLivePreviewTransition";
export type { TanstackPreviewTransition, TanstackPreviewLeaseMode, TanstackPreviewTransitionReason } from "./tanstackLivePreviewTransition";

export { PROJECT_THUMBNAIL_MAX_BYTES, assertProjectThumbnailJpeg, assertBrowserDebugJpeg } from "./projectThumbnail";

/** Debug output is deliberately distinct from trusted verification evidence.
 * Application content is untrusted and may be sensitive. This internal seam is
 * not exposed to the editor or model until synthetic-data admission exists. */
export type BrowserDebugCommand = BrowserCheckStep | {op:"snapshot"|"screenshot"|"reload"|"close"} |
  {op:"press";key:"Enter"|"Escape"|"Tab"|"ArrowDown"|"ArrowUp"|"Space"} |
  {op:"resize";width:number;height:number} | {op:"scroll";deltaY:number} | {op:"wait";ms:number};
export type BrowserDebugObservation = Readonly<{kind:"debug-observation";sequence:number;outcome:"ready"|"ok"|"action-failed";
  state:BrowserFailureObservation;diagnostics:readonly TanstackWorkerBrowserDiagnosticV1[];text:string;accessibility:string;jpeg:string|null;viewport:Readonly<{width:number;height:number}>}>;
export type BrowserDebugClosed = Readonly<{kind:"debug-closed";sequence:number}>;
const debugInt=(n:unknown,min:number,max:number):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=min&&n<=max;
export function parseBrowserDebugCommand(value:unknown,checks:BrowserFunctionalChecks):BrowserDebugCommand {
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid debug command.");
  const c=value as Record<string,unknown>, keys=Object.keys(c).sort().join(",");
  if(keys==="op"&&(c.op==="snapshot"||c.op==="screenshot"||c.op==="reload"||c.op==="close"))return {op:c.op};
  if(keys==="key,op"&&c.op==="press"&&typeof c.key==="string"&&["Enter","Escape","Tab","ArrowDown","ArrowUp","Space"].includes(c.key))return {op:"press",key:c.key as Extract<BrowserDebugCommand,{op:"press"}>["key"]};
  if(keys==="height,op,width"&&c.op==="resize"&&debugInt(c.width,320,1600)&&debugInt(c.height,320,1600))return {op:"resize",width:c.width,height:c.height};
  if(keys==="ms,op"&&c.op==="wait"&&debugInt(c.ms,0,2000))return {op:"wait",ms:c.ms};
  if(keys==="deltaY,op"&&c.op==="scroll"&&debugInt(c.deltaY,-2000,2000))return {op:"scroll",deltaY:c.deltaY};
  const step=parseBrowserFunctionalChecks([c,{op:"assert-route",path:"/"}])[0]!;
  if((step.op==="navigate"||step.op==="assert-route")&&step.path!=="/"&&!checks.some(s=>(s.op==="navigate"||s.op==="assert-route")&&s.path===step.path))throw Error("Debug route denied.");
  return step;
}
export function parseBrowserDebugMessage(value:unknown):BrowserDebugObservation|BrowserDebugClosed {
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid debug message.");
  const m=value as Record<string,unknown>,keys=Object.keys(m).sort().join(",");
  if(!debugInt(m.sequence,0,191))throw Error("Invalid debug sequence.");
  if(m.kind==="debug-closed"&&keys==="kind,sequence")return {kind:m.kind,sequence:m.sequence};
  const state=parseBrowserFailureObservation(m.state);
  if(m.kind!=="debug-observation"||keys!=="accessibility,diagnostics,jpeg,kind,outcome,sequence,state,text,viewport"||!state||
    (m.outcome!=="ready"&&m.outcome!=="ok"&&m.outcome!=="action-failed")||typeof m.text!=="string"||m.text.length>3200||typeof m.accessibility!=="string"||m.accessibility.length>1600||
    !Array.isArray(m.diagnostics)||m.diagnostics.length>32||!m.diagnostics.every(isTanstackWorkerBrowserDiagnostic)||
    (m.jpeg!==null&&(typeof m.jpeg!=="string"||m.jpeg.length>Math.ceil(PROJECT_THUMBNAIL_MAX_BYTES/3)*4)))throw Error("Invalid debug observation.");
  if(!m.viewport||typeof m.viewport!=="object"||Array.isArray(m.viewport))throw Error("Invalid debug viewport.");
  const viewport=m.viewport as Record<string,unknown>;
  if(Object.keys(viewport).sort().join(",")!=="height,width"||!debugInt(viewport.width,320,1600)||!debugInt(viewport.height,320,1600))throw Error("Invalid debug viewport.");
  const dimensions={width:viewport.width,height:viewport.height};
  if(typeof m.jpeg==="string"){
    const decoded=atob(m.jpeg);if(btoa(decoded)!==m.jpeg)throw Error("Invalid debug JPEG.");assertBrowserDebugJpeg(Uint8Array.from(decoded,c=>c.charCodeAt(0)),dimensions);
  }
  return {kind:m.kind,sequence:m.sequence,outcome:m.outcome,state,text:m.text,accessibility:m.accessibility,jpeg:m.jpeg,viewport:dimensions,diagnostics:m.diagnostics as TanstackWorkerBrowserDiagnosticV1[]};
}

export * from "./candidateCommerce";

export { ZOEBUILD_TIMING, assertZoeBuildTimingPolicy, ZOEBUILD_PREVIEW_CAPACITY, ZOEBUILD_BUILD_CAPACITY, zoeBuildGlobalPreviewImageLimit } from "@zoeskoul/build-contracts";

export * from "./previewAdmission";
