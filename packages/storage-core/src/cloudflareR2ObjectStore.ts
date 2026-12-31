/**
 * ZoeBuild AI4B2 — private Cloudflare R2 object storage adapter.
 *
 * AWS Signature V4 over native fetch, with no SDK / workspace dependency added.
 * All inputs remain server-owned. This intentionally exposes NO public URLs,
 * upload presigning, listing or arbitrary S3 commands. The original-object
 * multipart port is separately constructed for trusted durable callers. A separate trusted
 * reclamation port supports only native original-object deletion.
 * Media and publish artifacts use separate fixed private key policies.
 */
import type { BuildMediaPrivateObjectStore } from "./projectMediaStorage";
import { NATIVE_AV_MIME_BY_EXTENSION,WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION,PROJECT_FILE_MIMES,PRIVATE_ORIGINAL_PART_BYTES,PRIVATE_ORIGINAL_MAX_PARTS,ZOEBUILD_PROJECT_LIMITS,ZOEBUILD_HOSTING_LIMITS,ZOEBUILD_TIMING } from "@zoeskoul/build-contracts";

export type BuildMediaR2Configuration = Readonly<{
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}>;

export class BuildMediaR2Error extends Error {
  readonly code: string;
  readonly status: number | null;
  constructor(code: string, status: number | null = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.name = "BuildMediaR2Error";
  }
}

const MIB = 1024 * 1024;
// R2's documented effective maximum (5 TiB minus 5 GiB). Not a plan limit.
export const R2_MULTIPART_OBJECT_MAX_BYTES = 5 * 1024 ** 4 - 5 * 1024 ** 3;
const R2_PART_COUNT = PRIVATE_ORIGINAL_MAX_PARTS;
export const R2_ORIGINAL_RANGE_BYTES = 16 * MIB;
export type R2MultipartPlan = Readonly<{byteLength:number;partBytes:number;partCount:number}>;
export type R2MultipartPart = Readonly<{partNumber:number;byteLength:number;etag:string}>;
export type R2MultipartIdentity = Readonly<{key:string;writeId:string;uploadId:string;byteLength:number}>;
export function planR2Multipart(byteLength:number):R2MultipartPlan {
  if(!Number.isSafeInteger(byteLength)||byteLength<1||byteLength>R2_MULTIPART_OBJECT_MAX_BYTES)
    refuse("BUILD_MEDIA_R2_MULTIPART_SIZE_INVALID");
  const partBytes=Math.max(PRIVATE_ORIGINAL_PART_BYTES,Math.ceil(byteLength/R2_PART_COUNT/MIB)*MIB);
  return {byteLength,partBytes,partCount:Math.ceil(byteLength/partBytes)};
}
export function r2MultipartPartBytes(plan:R2MultipartPlan,partNumber:number):number {
  const canonical=planR2Multipart(plan.byteLength);
  if(plan.partBytes!==canonical.partBytes||plan.partCount!==canonical.partCount||
      !Number.isSafeInteger(partNumber)||partNumber<1||partNumber>plan.partCount)
    refuse("BUILD_MEDIA_R2_MULTIPART_PART_INVALID");
  return Math.min(plan.partBytes,plan.byteLength-(partNumber-1)*plan.partBytes);
}
const IMAGE_BYTES_LIMIT = ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
const KEY = /^project-media\/[A-Za-z0-9_-]{4,128}\/[A-Za-z0-9_-]{4,128}\/[A-Za-z0-9_-]{10,128}\/[0-9a-f]{64}$/;
const VARIANT_KEY = /^project-media-variants\/[A-Za-z0-9_-]{4,128}\/[A-Za-z0-9_-]{4,128}\/[A-Za-z0-9_-]{10,128}\/[0-9a-f]{64}\/(?:image-(?:thumb|card|hero)|video-(?:desktop|mobile|background-mobile|poster))-v1\/[0-9a-f]{64}$/;
const THUMBNAIL_KEY = /^project-thumbnails\/[0-9a-f]{64}\/[A-Za-z0-9_-]{4,128}\/[1-9][0-9]{0,15}\/homepage-v1$/;
const PUBLISH_KEY = /^published-artifacts\/[A-Za-z0-9_-]{4,128}\/[A-Za-z0-9_-]{4,128}\/[1-9][0-9]{0,15}\/[0-9a-f]{64}\/[0-9a-f]{64}$/;
export const PUBLISH_BUNDLE_BYTES_LIMIT = ZOEBUILD_HOSTING_LIMITS.publicationObjectBytes;
const BUCKET = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;
const HEX_ACCOUNT = /^[0-9a-f]{32}$/;
const ACCESS_KEY = /^[A-Za-z0-9]{16,128}$/;
const SECRET_KEY = /^[A-Za-z0-9+\/=_-]{16,256}$/;
const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/avif"]);
const encoder = new TextEncoder();

function refuse(code: string): never { throw new BuildMediaR2Error(code); }
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}
async function sha256(data: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(data))));
}
async function hmac(key: Uint8Array, value: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey("raw", Uint8Array.from(key), {name: "HMAC", hash: "SHA-256"}, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(value)));
}
function safeConfig(input: BuildMediaR2Configuration): BuildMediaR2Configuration {
  if (!input || !HEX_ACCOUNT.test(input.accountId) || !BUCKET.test(input.bucket) ||
      !ACCESS_KEY.test(input.accessKeyId) || !SECRET_KEY.test(input.secretAccessKey)) {
    refuse("BUILD_MEDIA_R2_CONFIG_INVALID");
  }
  return {...input};
}
function safeKey(key: string, pattern: RegExp): string {
  if (typeof key !== "string" || !pattern.test(key)) refuse("BUILD_MEDIA_R2_KEY_INVALID");
  return key;
}

/** Keeps the signer unit-testable without permitting arbitrary HTTP origins. */
type R2Options = Readonly<{fetchImpl?: typeof fetch; now?: () => Date; timeoutMs?: number}>;

export function createCloudflareR2PrivateObjectStore(rawConfig: BuildMediaR2Configuration, options: R2Options = {}): BuildMediaPrivateObjectStore {
  return createPrivateStore(rawConfig, options, KEY, IMAGE_BYTES_LIMIT, new Set([...IMAGE_MIME, ...Object.values(NATIVE_AV_MIME_BY_EXTENSION), ...Object.values(WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION), ...PROJECT_FILE_MIMES])).store;
}

/** Read-only retained-media reconciliation. No listing, PUT or DELETE is
 * exposed. HEAD checks object presence and length, not content integrity. */
export function createCloudflareR2MediaInventoryReader(rawConfig: BuildMediaR2Configuration, options: R2Options = {}) {
  const original = createPrivateStore(rawConfig, options, KEY, IMAGE_BYTES_LIMIT, IMAGE_MIME);
  const variant = createPrivateStore(rawConfig, options, VARIANT_KEY, IMAGE_BYTES_LIMIT, IMAGE_MIME);
  return { stat: (key: string,verifyDigest=false) => (key.startsWith("project-media-variants/") ? variant : original).stat(key,verifyDigest) };
}

/** Metadata and bounded digest verification for private retained objects.
 * Keep the existing key grammars and bucket credentials separate. */
export function createCloudflareR2ThumbnailInventoryReader(rawConfig: BuildMediaR2Configuration, options: R2Options = {}) {
  const {stat} = createPrivateStore(rawConfig, options, THUMBNAIL_KEY, 512 * 1024, new Set(["image/jpeg"]), false);
  return {stat};
}
export function createCloudflareR2PublishInventoryReader(rawConfig: BuildMediaR2Configuration, options: R2Options = {}) {
  const {stat} = createPrivateStore(rawConfig, options, PUBLISH_KEY, PUBLISH_BUNDLE_BYTES_LIMIT, new Set(["application/json"]));
  return {stat};
}

/** Destructive capability deliberately separate from the ordinary read/put store.
 * Call only after the server has established a stale, uncommitted upload intent.
 * The key grammar excludes derivatives, thumbnails and published bundles. */
export function createCloudflareR2NativeReclamationStore(rawConfig: BuildMediaR2Configuration, options: R2Options = {}) {
  const {removeNative} = createPrivateStore(rawConfig, options, KEY, IMAGE_BYTES_LIMIT, IMAGE_MIME);
  return {removeNative};
}

/** Deletion-worker-only exact thumbnail reclamation. A missing object is
 * idempotent success; any uncertain HTTP response leaves the cursor retained. */
export function createCloudflareR2ThumbnailReclamationStore(rawConfig: BuildMediaR2Configuration, options: R2Options = {}) {
  const {removeThumbnail}=createPrivateStore(rawConfig,options,THUMBNAIL_KEY,512*1024,new Set(["image/jpeg"]),false);
  return {removeThumbnail};
}

/** Separate immutable derivative namespace; original keys remain disallowed. */
export function createCloudflareR2VariantStore(rawConfig: BuildMediaR2Configuration, options: R2Options = {}): BuildMediaPrivateObjectStore {
  return createPrivateStore(rawConfig, options, VARIANT_KEY, IMAGE_BYTES_LIMIT, new Set(["image/jpeg","image/webp","video/mp4"])).store;
}

/** Read-only chunk transport for already-authorized managed revision bindings.
 * Reuse the original and variant key policies and canonical object budget. */
export function createCloudflareR2ManagedBinaryChunkReader(rawConfig:BuildMediaR2Configuration,options:R2Options={}) {
  const original=createPrivateStore(rawConfig,options,KEY,IMAGE_BYTES_LIMIT,IMAGE_MIME);
  const variant=createPrivateStore(rawConfig,options,VARIANT_KEY,IMAGE_BYTES_LIMIT,IMAGE_MIME);
  return {readChunks(key:string,signal?:AbortSignal){
    return (key.startsWith("project-media-variants/")?variant:original).readChunks(key,signal);
  }};
}

/** Separate trusted publisher credentials/bucket; never widens the media store. */
export type PublishBundleChunkUpload = Readonly<{
  key: string;
  byteLength: number;
  sha256: string;
  /** Repeatable, pre-attested canonical bytes, in bounded chunks. */
  chunks: Iterable<Uint8Array>;
}>;
// Transport working buffer, not a new publication resource limit.
export const PUBLISH_UPLOAD_CHUNK_BYTES = 64 * 1024;
export type BuildPublishBundleStore = BuildMediaPrivateObjectStore & {
  /** Fixed-length signed upload. Caller must verify immutable readback. */
  putChunksIfAbsent(input: PublishBundleChunkUpload): Promise<"created" | "already-exists">;
  /** Trusted immutable bundle readback; throws on absent or incomplete objects. */
  readChunks(key: string,signal?:AbortSignal): AsyncIterable<Uint8Array>;
};
export function createCloudflareR2PublishBundleStore(rawConfig: BuildMediaR2Configuration, options: R2Options = {}): BuildPublishBundleStore {
  const {store, readChunks, putPublishChunks} = createPrivateStore(rawConfig, options, PUBLISH_KEY, PUBLISH_BUNDLE_BYTES_LIMIT, new Set(["application/json"]));
  return {...store, readChunks, putChunksIfAbsent: putPublishChunks};
}

/** Only the thumbnail adapter can replace an object, for an explicit refresh. */
export interface BuildThumbnailObjectStore extends BuildMediaPrivateObjectStore {
  replace(input: Parameters<BuildMediaPrivateObjectStore["putIfAbsent"]>[0]): Promise<void>;
}
export function createCloudflareR2ThumbnailStore(rawConfig: BuildMediaR2Configuration, options: R2Options = {}): BuildThumbnailObjectStore {
  const {store, replace} = createPrivateStore(rawConfig, options, THUMBNAIL_KEY, 512 * 1024, new Set(["image/jpeg"]), false);
  return {...store, replace};
}

/** Exact private original-object transport. Call only after durable owner-scoped
 * admission/reservation. No browser routes or ordinary buffered callers use it. */
export function createCloudflareR2OriginalMultipartStore(rawConfig:BuildMediaR2Configuration,options:R2Options={}) {
  return createPrivateStore(rawConfig,options,KEY,IMAGE_BYTES_LIMIT,new Set([...IMAGE_MIME,"video/mp4",...PROJECT_FILE_MIMES])).multipart;
}

/** Mail uses the same signed immutable transport, never an IDE key or bucket.
 * This is a server-side byte port, not an authorization or quota decision.
 * Callers must reserve the exact reference durably before writing, and must
 * establish tenant membership again before reading any persisted reference.
 */
export type MailPrivateObjectKind = "message" | "attachment" | "form-upload" | "campaign-artifact" | "media" | "export";
export type MailPrivateObjectReference = Readonly<{
  version: 1;
  objectKey: string;
  sha256: string;
  byteLength: number;
}>;
const MAIL_PRIVATE_KEY = /^mail-private\/v1\/[0-9a-f]{64}\/(?:message|attachment|form-upload|campaign-artifact|media|export)\/[0-9a-f]{64}$/;
const MAIL_PRIVATE_BUCKET = /^zoemail-r2(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?$/;
const MAIL_PRIVATE_KINDS = new Set<MailPrivateObjectKind>(["message", "attachment", "form-upload", "campaign-artifact", "media", "export"]);
const DIGEST = /^[0-9a-f]{64}$/;
export function createCloudflareR2MailObjectStore(rawConfig: BuildMediaR2Configuration,
    scope: Readonly<{tenantId: string; kind: MailPrivateObjectKind; maxBytes: number}>, options: R2Options = {}) {
  if (!rawConfig || !MAIL_PRIVATE_BUCKET.test(rawConfig.bucket)) refuse("MAIL_R2_BUCKET_INVALID");
  if (!scope || typeof scope.tenantId !== "string" || !scope.tenantId || scope.tenantId.length > 256 ||
      scope.tenantId !== scope.tenantId.trim() || /[\u0000-\u001f\u007f]/.test(scope.tenantId) ||
      !MAIL_PRIVATE_KINDS.has(scope.kind) || !Number.isSafeInteger(scope.maxBytes) || scope.maxBytes < 1 ||
      scope.maxBytes > 0x7fffffff) refuse("MAIL_R2_SCOPE_INVALID");
  const {tenantId, kind, maxBytes} = scope;
  const {store, listMail} = createPrivateStore(rawConfig, options, MAIL_PRIVATE_KEY, maxBytes, new Set(["application/octet-stream"]));
  // Do not embed customer email addresses or other identifiers in remote keys.
  const prefix = async () => `mail-private/v1/${await sha256(encoder.encode(tenantId))}/${kind}/`;
  function size(bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > maxBytes)
      refuse("MAIL_R2_SIZE_INVALID");
  }
  async function referenceFor(bytes: Uint8Array): Promise<MailPrivateObjectReference> {
    size(bytes);
    const snapshot = Uint8Array.from(bytes);
    const digest = await sha256(snapshot);
    return Object.freeze({version: 1, objectKey: (await prefix()) + digest, sha256: digest, byteLength: snapshot.byteLength});
  }
  async function validatedReference(input: MailPrivateObjectReference): Promise<MailPrivateObjectReference> {
    // Snapshot before the first await; no caller-controlled mutation during I/O.
    const ref = {...input};
    if (ref.version !== 1 || typeof ref.sha256 !== "string" || !DIGEST.test(ref.sha256) ||
        typeof ref.objectKey !== "string" || !MAIL_PRIVATE_KEY.test(ref.objectKey) ||
        !Number.isSafeInteger(ref.byteLength) || ref.byteLength < 1 || ref.byteLength > maxBytes ||
        ref.objectKey !== (await prefix()) + ref.sha256) refuse("MAIL_R2_REFERENCE_INVALID");
    return ref;
  }
  async function checkedRead(ref: MailPrivateObjectReference): Promise<Uint8Array> {
    const bytes = await store.read(ref.objectKey);
    if (!bytes) refuse("MAIL_R2_OBJECT_MISSING");
    if (bytes.byteLength !== ref.byteLength || await sha256(bytes) !== ref.sha256)
      refuse("MAIL_R2_INTEGRITY_FAILURE");
    return bytes;
  }
  return {
    referenceFor,
    // Only the exact tenant namespace, with an explicit upper bound. Never
    // expose generic bucket or IDE enumeration through the Mail port.
    async inventory() {
      return listMail((await prefix()).slice(0, -(kind.length + 1)));
    },
    async putVerified(input: MailPrivateObjectReference, bytes: Uint8Array): Promise<"created" | "already-exists"> {
      size(bytes);
      const snapshot = Uint8Array.from(bytes);
      const ref = await validatedReference(input);
      if (snapshot.byteLength !== ref.byteLength || await sha256(snapshot) !== ref.sha256)
        refuse("MAIL_R2_INTEGRITY_FAILURE");
      const result = await store.putIfAbsent({key: ref.objectKey, bytes: snapshot, mimeType: "application/octet-stream", sha256: ref.sha256});
      // A conditional-write collision is not proof of integrity. Read back
      // exact bytes even when the object already existed before this request.
      await checkedRead(ref);
      return result;
    },
    async readVerified(input: MailPrivateObjectReference): Promise<Uint8Array> {
      return checkedRead(await validatedReference(input));
    },
  };
}

function createPrivateStore(rawConfig: BuildMediaR2Configuration, options: R2Options,
  keyPattern: RegExp, maxBytes: number, mimeTypes: ReadonlySet<string>, digestInKey = true) {
  const config = safeConfig(rawConfig);
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const timing=ZOEBUILD_TIMING.storage;
  const timeoutMs = options.timeoutMs ?? timing.r2RequestMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < timing.r2MinimumRequestMs || timeoutMs > timing.r2MaximumRequestMs) {
    refuse("BUILD_MEDIA_R2_TIMEOUT_INVALID");
  }
  const host = `${config.accountId}.r2.cloudflarestorage.com`;

  // SigV4's derived signing key is scoped to the credential, UTC date,
  // region and service, not to an individual object or request. Keep only
  // one non-extractable key per port instance, not a process-wide secret
  // cache. Concurrent requests on the same date share the derivation.
  let dailyKey: {date: string; key: Promise<CryptoKey>} | undefined;
  async function deriveSigningKey(date: string): Promise<CryptoKey> {
    let key = await hmac(encoder.encode(`AWS4${config.secretAccessKey}`), date);
    key = await hmac(key, "auto");
    key = await hmac(key, "s3");
    key = await hmac(key, "aws4_request");
    return crypto.subtle.importKey("raw", Uint8Array.from(key), {name: "HMAC", hash: "SHA-256"}, false, ["sign"]);
  }
  function signingKeyFor(date: string): Promise<CryptoKey> {
    if (dailyKey?.date === date) return dailyKey.key;
    const entry = {date, key: deriveSigningKey(date)};
    dailyKey = entry;
    // A failed derivation must not poison later requests or clear a newer day.
    void entry.key.catch(() => { if (dailyKey === entry) dailyKey = undefined; });
    return entry.key;
  }

  async function signedRequest(input: Readonly<{
    method: "GET" | "HEAD" | "PUT" | "DELETE" | "POST";
    key: string;
    bytes?: Uint8Array;
    publishStream?: Readonly<{body: ReadableStream<Uint8Array>; byteLength: number; sha256: string}>;
    mimeType?: string;
    replace?: boolean;
    multipart?: Readonly<{query:Readonly<Record<string,string>>;createOnly?:boolean;writeId?:string}>;
    range?: string;
    listExactMultipart?: true;
    mailInventory?: true;
    inventory?: true;
    signal?: AbortSignal;
  }>): Promise<Response> {
    // Include signing in the existing per-request budget; do not dispatch
    // a request after its parent operation has expired.
    const timeout=AbortSignal.timeout(timeoutMs);
    const signal=input.signal?AbortSignal.any([input.signal,timeout]):timeout;
    if(signal.aborted)throw new BuildMediaR2Error("BUILD_MEDIA_R2_NETWORK_UNAVAILABLE");
    const key = input.mailInventory ? input.key : safeKey(input.key, keyPattern);
    if(input.mailInventory && (keyPattern!==MAIL_PRIVATE_KEY || input.method!=="GET" ||
        !/^mail-private\/v1\/[a-f0-9]{64}\/$/.test(key) || input.multipart?.query.prefix!==key ||
        input.multipart.query["list-type"]!=="2" || input.multipart.query["max-keys"]!=="128"))
      refuse("MAIL_R2_SCOPE_INVALID");
    // ListMultipartUploads is bucket-scoped, but the only allowed listing is
    // a signed exact original-key prefix. No generic bucket listing surface.
    if(input.listExactMultipart&&(keyPattern!==KEY||input.method!=="GET"||input.multipart?.query.prefix!==key||input.multipart.query.uploads!==""||input.multipart.query["max-uploads"]!=="2"))refuse("BUILD_MEDIA_R2_MULTIPART_ID_INVALID");
    const path = input.listExactMultipart || input.mailInventory?`/${config.bucket}`:`/${config.bucket}/${key}`; // Strict ASCII key grammar.
    // Encode each query name/value exactly once using AWS's RFC3986 rules.
    const encode=(value:string)=>encodeURIComponent(value).replace(/[!'()*]/g,c=>`%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const query=Object.entries(input.multipart?.query??{}).map(([k,v])=>[encode(k),encode(v)] as const)
      .sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${k}=${v}`).join("&");
    const instant = now();
    if (!(instant instanceof Date) || !Number.isFinite(instant.valueOf())) {
      refuse("BUILD_MEDIA_R2_CLOCK_INVALID");
    }
    const amzDate = instant.toISOString().replace(/[-:]|\.\d{3}/g, "");
    const date = amzDate.slice(0, 8);
    const streamed = input.publishStream;
    if (streamed && (keyPattern !== PUBLISH_KEY || input.method !== "PUT" || input.bytes !== undefined ||
        input.replace || input.multipart || input.range || input.mimeType !== "application/json"))
      refuse("BUILD_MEDIA_R2_UPLOAD_INVALID");
    const digest = streamed?.sha256 ?? await sha256(input.bytes??new Uint8Array());
    const headers: Record<string, string> = {
      host,
      "x-amz-content-sha256": digest,
      "x-amz-date": amzDate,
    };
    // Fetch may transparently negotiate compression. Sign the requested
    // representation for both metadata and its exact-key streaming fallback.
    if(input.inventory)headers["accept-encoding"]="identity";
    if (input.mimeType!==undefined) headers["content-type"]=input.mimeType;
    if (streamed) headers["content-length"] = String(streamed.byteLength);
    if (input.multipart) {
      if(input.multipart.createOnly)headers["if-none-match"]="*";
      if(input.multipart.writeId)headers["x-amz-meta-write-id"]=input.multipart.writeId;
    } else if(input.method==="PUT"&&!input.replace)headers["if-none-match"]="*";
    if(input.range!==undefined)headers.range=input.range;
    const headerNames = Object.keys(headers).sort();
    const signedHeaders = headerNames.join(";");
    const canonicalHeaders = headerNames.map(name => `${name}:${headers[name]}\n`).join("");
    const canonicalRequest = [input.method, path, query, canonicalHeaders, signedHeaders, digest].join("\n");
    const scope = `${date}/auto/s3/aws4_request`;
    const toSign = ["AWS4-HMAC-SHA256", amzDate, scope,
      await sha256(encoder.encode(canonicalRequest))].join("\n");
    const signingKey = await signingKeyFor(date);
    const signature = hex(new Uint8Array(await crypto.subtle.sign("HMAC", signingKey, encoder.encode(toSign))));
    const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const requestHeaders = new Headers(headers);
    requestHeaders.set("authorization", authorization);
    // 'host' is owned by fetch/URL (can't be spoofed); the signer still signs it.
    requestHeaders.delete("host");
    try {
      signal.throwIfAborted();
      return await fetchImpl(`https://${host}${path}${query?`?${query}`:""}`, {
        method: input.method,
        headers: requestHeaders,
        ...(streamed ? {body: streamed.body, duplex: "half" as const} :
          input.bytes!==undefined ? {body: Uint8Array.from(input.bytes)} : {}),
        redirect: "error",
        cache: "no-store",
        signal,
      });
    } catch(error) {
      // Node may reject malformed length syntax before exposing a Response.
      // Only a specific parser failure on metadata can retry as a signed GET.
      const cause=error instanceof Error?error.cause:undefined;
      if(input.inventory&&input.method==="HEAD"&&cause&&typeof cause==="object"&&"code" in cause&&
        (cause.code==="HPE_INVALID_CONTENT_LENGTH"||cause.code==="HPE_UNEXPECTED_CONTENT_LENGTH"))
        refuse("BUILD_MEDIA_R2_HEAD_LENGTH_INVALID");
      // No exception details: errors from SDK/network clients can contain URLs or secrets.
      throw new BuildMediaR2Error("BUILD_MEDIA_R2_NETWORK_UNAVAILABLE");
    }
  }

  async function put({key, bytes, mimeType, sha256: expectedDigest}: Parameters<BuildMediaPrivateObjectStore["putIfAbsent"]>[0], replace: boolean): Promise<"created" | "already-exists"> {
      if (replace && keyPattern !== THUMBNAIL_KEY) refuse("BUILD_MEDIA_R2_UPLOAD_INVALID");
      safeKey(key, keyPattern);
      if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > maxBytes ||
          !mimeTypes.has(mimeType) || !/^[0-9a-f]{64}$/.test(expectedDigest)) {
        refuse("BUILD_MEDIA_R2_UPLOAD_INVALID");
      }
      const snapshot = Uint8Array.from(bytes);
      if (await sha256(snapshot) !== expectedDigest || (digestInKey && key.split("/").at(-1) !== expectedDigest)) {
        refuse("BUILD_MEDIA_R2_UPLOAD_DIGEST_MISMATCH");
      }
      const response = await signedRequest({method: "PUT", key, bytes: snapshot, mimeType, replace});
      try {
        if (response.status === 200 || response.status === 201 || response.status === 204) return "created";
        if (!replace && response.status === 412) return "already-exists";
        throw new BuildMediaR2Error("BUILD_MEDIA_R2_WRITE_FAILED", response.status);
      } finally { await response.body?.cancel().catch(() => {}); }
  }
  async function putPublishChunks(input: PublishBundleChunkUpload): Promise<"created" | "already-exists"> {
    const {key, byteLength, sha256: expectedDigest, chunks} = input;
    if (keyPattern !== PUBLISH_KEY) refuse("BUILD_MEDIA_R2_UPLOAD_INVALID");
    safeKey(key, keyPattern);
    if (!Number.isSafeInteger(byteLength) || byteLength <= 0 || byteLength > maxBytes ||
        !/^[0-9a-f]{64}$/.test(expectedDigest) || key.split("/").at(-1) !== expectedDigest)
      refuse("BUILD_MEDIA_R2_UPLOAD_INVALID");
    const iterator = chunks[Symbol.iterator]();
    let total = 0, complete = false, stopped = false;
    const stop = () => {
      if (!stopped) { stopped = true; iterator.return?.(); }
    };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        try {
          const next = iterator.next();
          if (next.done || !(next.value instanceof Uint8Array) || !next.value.byteLength ||
              next.value.byteLength > PUBLISH_UPLOAD_CHUNK_BYTES || total + next.value.byteLength > byteLength)
            refuse("BUILD_MEDIA_R2_UPLOAD_LENGTH_INVALID");
          const chunk = Uint8Array.from(next.value);
          total += chunk.byteLength;
          if (total === byteLength) {
            if (!iterator.next().done) refuse("BUILD_MEDIA_R2_UPLOAD_LENGTH_INVALID");
            complete = true;
          }
          controller.enqueue(chunk);
          if (complete) controller.close();
        } catch (error) { stop(); controller.error(error); }
      },
      cancel() { stop(); },
    }, {highWaterMark: 0});
    try {
      const response = await signedRequest({method: "PUT", key, mimeType: "application/json",
        publishStream: {body, byteLength, sha256: expectedDigest}});
      try {
        if (response.status === 412) return "already-exists";
        if (response.status === 200 || response.status === 201 || response.status === 204) {
          if (!complete || total !== byteLength) refuse("BUILD_MEDIA_R2_UPLOAD_LENGTH_INVALID");
          return "created";
        }
        throw new BuildMediaR2Error("BUILD_MEDIA_R2_WRITE_FAILED", response.status);
      } finally { await response.body?.cancel().catch(() => {}); }
    } finally {
      stop();
      if (!body.locked) await body.cancel().catch(() => {});
    }
  }
  async function openRead(key:string,signal?:AbortSignal):Promise<Response|null> {
      safeKey(key, keyPattern);
      const response = await signedRequest({method: "GET", key,signal});
      if (response.status === 404) { await response.body?.cancel().catch(() => {}); return null; }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        throw new BuildMediaR2Error("BUILD_MEDIA_R2_READ_FAILED", response.status);
      }
      const sizeHeader = response.headers.get("content-length");
      if (sizeHeader !== null && (!/^\d+$/.test(sizeHeader) || Number(sizeHeader) > maxBytes)) {
        await response.body?.cancel().catch(() => {});
        refuse("BUILD_MEDIA_R2_READ_TOO_LARGE");
      }
      if (!response.body) refuse("BUILD_MEDIA_R2_READ_EMPTY");
      return response;
  }
  async function* readChunks(key:string,signal?:AbortSignal):AsyncGenerator<Uint8Array> {
    const response=await openRead(key,signal);
    if (!response) throw new BuildMediaR2Error("BUILD_MEDIA_R2_READ_FAILED",404);
    const reader=response.body!.getReader();
    const declared=response.headers.get("content-length");
    let total=0;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const {done,value}=await reader.read();
        signal?.throwIfAborted();
        if (done) break;
        total+=value.byteLength;
        if(total>maxBytes||(declared!==null&&total>Number(declared)))refuse("BUILD_MEDIA_R2_READ_TOO_LARGE");
        yield value;
      }
      if(declared!==null&&total!==Number(declared))refuse("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
    } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  }
  const store: BuildMediaPrivateObjectStore = {
    putIfAbsent: input => put(input, false),
    async read(key) {
      const response=await openRead(key);
      if(!response)return null;
      const declared=response.headers.get("content-length");
      if(declared!==null)return exactBody(response,maxBytes,Number(declared));
      const reader = response.body!.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const {done, value} = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            refuse("BUILD_MEDIA_R2_READ_TOO_LARGE");
          }
          chunks.push(Uint8Array.from(value));
        }
      } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
      const result = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
      return result;
    },
  };
  // Bound both declared and actual response length before allocating/copying.
  async function exactBody(response:Response,max:number,expected?:number):Promise<Uint8Array>{
    try{
      const length=response.headers.get("content-length");
      if(length!==null&&(!/^\d+$/.test(length)||Number(length)>max||(expected!==undefined&&Number(length)!==expected)))
        refuse("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
      if(!response.body)refuse("BUILD_MEDIA_R2_READ_EMPTY");
      const result=new Uint8Array(expected??max),reader=response.body.getReader();
      let offset=0;
      try{
        while(true){const {done,value}=await reader.read();if(done)break;
          if(offset+value.byteLength>result.length)refuse("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
          result.set(value,offset);offset+=value.byteLength;
        }
      }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
      if(expected!==undefined&&offset!==expected)refuse("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
      return expected===undefined?result.slice(0,offset):result;
    }finally{await response.body?.cancel().catch(()=>{});}
  }
  function originalKey(key:string){
    if(keyPattern!==KEY)refuse("BUILD_MEDIA_R2_KEY_INVALID");
    return safeKey(key,KEY);
  }
  function writeIdentity(writeId:string){
    if(!/^[a-f0-9]{32}$/.test(writeId))refuse("BUILD_MEDIA_R2_MULTIPART_ID_INVALID");
  }
  function uploadIdentity(id:R2MultipartIdentity){
    originalKey(id.key);writeIdentity(id.writeId);
    // Upload IDs are opaque but must be bounded and free of controls.
    if(typeof id.uploadId!=="string"||id.uploadId.length<1||id.uploadId.length>2048||/[^\x21-\x7e]/.test(id.uploadId))
      refuse("BUILD_MEDIA_R2_MULTIPART_ID_INVALID");
    return planR2Multipart(id.byteLength);
  }
  function validEtag(etag:string){return typeof etag==="string"&&/^"[0-9a-f]{32}"$/.test(etag);}
  async function xml(response:Response,max=65536){
    const raw=new TextDecoder("utf-8",{fatal:true}).decode(await exactBody(response,max));
    // No XML parser/DTD expansion. Only the fixed R2 success envelope is consumed.
    if(/<!DOCTYPE|<!ENTITY/i.test(raw))refuse("BUILD_MEDIA_R2_MULTIPART_RESPONSE_INVALID");
    return raw;
  }
  function decodeUploadId(value:string){
    const entities:Record<string,string>={"&amp;":"&","&lt;":"<","&gt;":">","&quot;":'"',"&apos;":"'"};
    const decoded=value.replace(/&(?:amp|lt|gt|quot|apos);/g,entity=>entities[entity]);
    return decoded;
  }
  const multipart={
    async begin(input:Readonly<{key:string;writeId:string;byteLength:number;mimeType:string}>):Promise<R2MultipartIdentity>{
      originalKey(input.key);writeIdentity(input.writeId);planR2Multipart(input.byteLength);
      if(!mimeTypes.has(input.mimeType))refuse("BUILD_MEDIA_R2_UPLOAD_INVALID");
      const response=await signedRequest({method:"POST",key:input.key,mimeType:input.mimeType,
        multipart:{query:{uploads:""},createOnly:true,writeId:input.writeId}});
      try{
        if(response.status!==200)throw new BuildMediaR2Error("BUILD_MEDIA_R2_MULTIPART_BEGIN_FAILED",response.status);
        const result=await xml(response);
        const matches=[...result.matchAll(/<UploadId>([^<]+)<\/UploadId>/g)];
        if(!/<InitiateMultipartUploadResult(?:\s[^>]*)?>/.test(result)||matches.length!==1||/<Error(?:\s|>)/.test(result))
          refuse("BUILD_MEDIA_R2_MULTIPART_RESPONSE_INVALID");
        const id={key:input.key,writeId:input.writeId,byteLength:input.byteLength,uploadId:decodeUploadId(matches[0][1])};
        uploadIdentity(id);return id;
      }finally{await response.body?.cancel().catch(()=>{});}
    },
    /** Recover only positive, unique evidence of a CreateMultipartUpload for
     * the server-owned original key. A missing/truncated list is NOT proof
     * that a dispatched request never created an upload. Never start again. */
    async recoverStartedUpload(input:Readonly<{key:string;writeId:string;byteLength:number}>):Promise<R2MultipartIdentity|null>{
      originalKey(input.key);writeIdentity(input.writeId);planR2Multipart(input.byteLength);
      const response=await signedRequest({method:"GET",key:input.key,listExactMultipart:true,
        multipart:{query:{uploads:"",prefix:input.key,"max-uploads":"2"}}});
      let id:R2MultipartIdentity;
      try{
        if(response.status!==200)throw new BuildMediaR2Error("BUILD_MEDIA_R2_MULTIPART_RECOVERY_UNVERIFIED",response.status);
        const raw=await xml(response);
        if(!/<ListMultipartUploadsResult(?:\s[^>]*)?>/.test(raw)||!/<\/ListMultipartUploadsResult>\s*$/.test(raw)||/<Error(?:\s|>)/.test(raw)||!/<IsTruncated>false<\/IsTruncated>/.test(raw)||/<IsTruncated>true<\/IsTruncated>/.test(raw))
          refuse("BUILD_MEDIA_R2_MULTIPART_RECOVERY_UNVERIFIED");
        const rows=[...raw.matchAll(/<Upload>([\s\S]*?)<\/Upload>/g)];
        if(rows.length!==[...raw.matchAll(/<Upload(?:\s[^>]*)?>/g)].length||rows.length!==[...raw.matchAll(/<\/Upload>/g)].length||rows.length>1)refuse("BUILD_MEDIA_R2_MULTIPART_RECOVERY_UNVERIFIED");
        if(!rows.length)return null;
        const keys=[...rows[0][1].matchAll(/<Key>([^<]+)<\/Key>/g)],ids=[...rows[0][1].matchAll(/<UploadId>([^<]+)<\/UploadId>/g)];
        if(keys.length!==1||keys[0][1]!==input.key||ids.length!==1)refuse("BUILD_MEDIA_R2_MULTIPART_RECOVERY_UNVERIFIED");
        id={...input,uploadId:decodeUploadId(ids[0][1])};uploadIdentity(id);
      }finally{await response.body?.cancel().catch(()=>{});}
      // Starting has never admitted parts. An already committed object or
      // disappeared upload requires reconciliation, not speculative adoption.
      if(await multipart.committedIdentity(id)!=="absent"||await multipart.isUploadAbsent(id))refuse("BUILD_MEDIA_R2_MULTIPART_RECOVERY_UNVERIFIED");
      return id;
    },
    async putPart(id:R2MultipartIdentity,partNumber:number,bytes:Uint8Array):Promise<R2MultipartPart>{
      const plan=uploadIdentity(id),size=r2MultipartPartBytes(plan,partNumber);
      if(!(bytes instanceof Uint8Array)||bytes.byteLength!==size)refuse("BUILD_MEDIA_R2_MULTIPART_PART_INVALID");
      const response=await signedRequest({method:"PUT",key:id.key,bytes:Uint8Array.from(bytes),
        multipart:{query:{partNumber:String(partNumber),uploadId:id.uploadId}}});
      try{
        if(response.status!==200)throw new BuildMediaR2Error("BUILD_MEDIA_R2_MULTIPART_PART_FAILED",response.status);
        const etag=response.headers.get("etag");if(etag===null||!validEtag(etag))refuse("BUILD_MEDIA_R2_MULTIPART_RESPONSE_INVALID");
        return {partNumber,byteLength:size,etag};
      }finally{await response.body?.cancel().catch(()=>{});}
    },
    async complete(id:R2MultipartIdentity,parts:readonly R2MultipartPart[]):Promise<void>{
      const plan=uploadIdentity(id);
      if(parts.length!==plan.partCount||parts.some((part,i)=>part.partNumber!==i+1||
        part.byteLength!==r2MultipartPartBytes(plan,i+1)||!validEtag(part.etag)))refuse("BUILD_MEDIA_R2_MULTIPART_PART_INVALID");
      const body=encoder.encode(`<CompleteMultipartUpload>${parts.map(part=>`<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${part.etag}</ETag></Part>`).join("")}</CompleteMultipartUpload>`);
      const response=await signedRequest({method:"POST",key:id.key,bytes:body,mimeType:"application/xml",
        multipart:{query:{uploadId:id.uploadId},createOnly:true}});
      try{
        if(response.status!==200)throw new BuildMediaR2Error("BUILD_MEDIA_R2_MULTIPART_COMPLETE_UNCONFIRMED",response.status);
        const result=await xml(response);
        // S3 may send a 200 containing an XML error. Do not treat it as committed.
        if(!/<CompleteMultipartUploadResult(?:\s[^>]*)?>/.test(result)||!/<\/CompleteMultipartUploadResult>/.test(result)||/<Error(?:\s|>)/.test(result))
          refuse("BUILD_MEDIA_R2_MULTIPART_COMPLETE_UNCONFIRMED");
      }finally{await response.body?.cancel().catch(()=>{});}
    },
    async abort(id:R2MultipartIdentity):Promise<void>{
      uploadIdentity(id);
      const response=await signedRequest({method:"DELETE",key:id.key,multipart:{query:{uploadId:id.uploadId}}});
      try{
        if(response.status!==204&&response.status!==404)throw new BuildMediaR2Error("BUILD_MEDIA_R2_MULTIPART_ABORT_FAILED",response.status);
      }finally{await response.body?.cancel().catch(()=>{});}
      // Abort is NOT proof a committed object is absent. Durable callers must reconcile.
    },
    async isUploadAbsent(id:R2MultipartIdentity):Promise<boolean>{
      uploadIdentity(id);
      const response=await signedRequest({method:"GET",key:id.key,multipart:{query:{uploadId:id.uploadId,"max-parts":"1"}}});
      try{
        if(response.status===404){const body=await xml(response);if(/<Code>NoSuchUpload<\/Code>/.test(body))return true;refuse("BUILD_MEDIA_R2_MULTIPART_ABSENCE_UNVERIFIED");}
        if(response.status===200){
          const body=await xml(response);
          if(/<Error(?:\s|>)/.test(body)||!/<ListPartsResult(?:\s[^>]*)?(?:\/>|>[\s\S]*<\/ListPartsResult>)\s*$/.test(body))refuse("BUILD_MEDIA_R2_MULTIPART_ABSENCE_UNVERIFIED");
          return false;
        }
        throw new BuildMediaR2Error("BUILD_MEDIA_R2_MULTIPART_ABSENCE_UNVERIFIED",response.status);
      }finally{await response.body?.cancel().catch(()=>{});}
    },
    async committedIdentity(id:R2MultipartIdentity):Promise<"matching"|"absent"|"different">{
      uploadIdentity(id);
      const response=await signedRequest({method:"HEAD",key:id.key});
      try{
        if(response.status===404)return "absent"; // not proof of terminal failure
        if(response.status!==200)throw new BuildMediaR2Error("BUILD_MEDIA_R2_HEAD_FAILED",response.status);
        return response.headers.get("content-length")===String(id.byteLength)&&response.headers.get("x-amz-meta-write-id")===id.writeId?"matching":"different";
      }finally{await response.body?.cancel().catch(()=>{});}
    },
    async readRange(input:Readonly<{key:string;byteLength:number;start:number;end:number;writeId:string}>):Promise<Uint8Array>{
      originalKey(input.key);writeIdentity(input.writeId);planR2Multipart(input.byteLength);
      const {start,end,byteLength}=input;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>=byteLength||end-start+1>R2_ORIGINAL_RANGE_BYTES)
        refuse("BUILD_MEDIA_R2_RANGE_INVALID");
      const response=await signedRequest({method:"GET",key:input.key,range:`bytes=${start}-${end}`});
      try{
        if(response.status!==206||response.headers.get("content-range")!==`bytes ${start}-${end}/${byteLength}`||
           response.headers.get("x-amz-meta-write-id")!==input.writeId||response.headers.has("content-encoding"))
          throw new BuildMediaR2Error("BUILD_MEDIA_R2_RANGE_UNVERIFIED",response.status);
        return await exactBody(response,end-start+1,end-start+1);
      }finally{await response.body?.cancel().catch(()=>{});}
    },
  };
  async function stat(key: string,verifyDigest=false): Promise<bigint | null> {
    let expected=digestInKey?key.split("/").at(-1):undefined;
    const head=await signedRequest({method:"HEAD",key,inventory:true}).catch(error=>{
      if(expected&&error instanceof BuildMediaR2Error&&error.code==="BUILD_MEDIA_R2_HEAD_LENGTH_INVALID")return null;
      throw error;
    });
    if(head)try {
      if(head.status===404)return null;
      if(head.status!==200)throw new BuildMediaR2Error("BUILD_MEDIA_R2_HEAD_FAILED",head.status);
      const checksum=head.headers.get("x-amz-checksum-sha256");
      let confirmed=false;
      if(checksum&&/^[a-zA-Z0-9+/]{43}=$/.test(checksum)){
        const digest=hex(Uint8Array.from(atob(checksum),c=>c.charCodeAt(0)));
        if(expected&&expected!==digest)refuse("BUILD_MEDIA_R2_INTEGRITY_FAILURE");
        expected=digest;
        confirmed=true;
      }
      const length=head.headers.get("content-length");
      if((!verifyDigest||confirmed)&&(head.headers.get("content-encoding")??"identity").toLowerCase()==="identity"&&
         !head.headers.has("content-range")&&length&&/^[1-9][0-9]{0,18}$/.test(length)){
        const size=BigInt(length);
        if(size<=9223372036854775807n&&(keyPattern!==PUBLISH_KEY||size<=BigInt(maxBytes)))return size;
      }
      // Mutable thumbnails have no digest in their key. Never infer one
      // from a multipart ETag or download unbounded originals.
    } finally {await head.body?.cancel().catch(()=>{});}
    if(!expected)refuse("BUILD_MEDIA_R2_HEAD_LENGTH_INVALID");
    const response=await signedRequest({method:"GET",key,inventory:true});
    try{
      if(response.status===404)return null;
      if(response.status!==200)throw new BuildMediaR2Error("BUILD_MEDIA_R2_READ_FAILED",response.status);
      if(!response.body||response.headers.has("content-range")||
         (response.headers.get("content-encoding")??"identity").toLowerCase()!=="identity")
        refuse("BUILD_MEDIA_R2_HEAD_LENGTH_INVALID");
      const length=response.headers.get("content-length");
      if(length!==null&&(!/^[1-9][0-9]{0,18}$/.test(length)||BigInt(length)>BigInt(maxBytes)))
        refuse("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
      const hash=process.getBuiltinModule("crypto").createHash("sha256");
      const reader=response.body.getReader();
      let total=0;
      try{
        for(;;){
          const {done,value}=await reader.read();
          if(done)break;
          total+=value.byteLength;
          if(total>maxBytes)refuse("BUILD_MEDIA_R2_READ_TOO_LARGE");
          hash.update(value);
        }
      }finally{reader.releaseLock();}
      if(!total||length!==null&&total!==Number(length))refuse("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
      if(hash.digest("hex")!==expected)refuse("BUILD_MEDIA_R2_INTEGRITY_FAILURE");
      return BigInt(total);
    }catch(error){
      if(error instanceof BuildMediaR2Error)throw error;
      throw new BuildMediaR2Error("BUILD_MEDIA_R2_NETWORK_UNAVAILABLE");
    }finally{await response.body?.cancel().catch(()=>{});}
  }
  async function removeNative(key: string): Promise<void> {
    if (keyPattern !== KEY || !/^project-media\/[A-Za-z0-9_-]{4,128}\/[A-Za-z0-9_-]{4,128}\/asset_[0-9a-f]{32}\/[0-9a-f]{64}$/.test(key))
      refuse("BUILD_MEDIA_R2_RECLAIM_KEY_INVALID");
    const response = await signedRequest({method: "DELETE", key});
    try {
      if (response.status !== 204) throw new BuildMediaR2Error("BUILD_MEDIA_R2_DELETE_FAILED", response.status);
    } finally { await response.body?.cancel().catch(() => {}); }
    if(await stat(key)!==null)refuse("BUILD_MEDIA_R2_DELETE_UNVERIFIED");
  }
  async function removeThumbnail(key:string):Promise<void>{
    if(keyPattern!==THUMBNAIL_KEY)refuse("BUILD_MEDIA_R2_RECLAIM_KEY_INVALID");
    safeKey(key,THUMBNAIL_KEY);
    if(await stat(key)===null)return;
    const response=await signedRequest({method:"DELETE",key});
    try{if(response.status!==204)throw new BuildMediaR2Error("BUILD_MEDIA_R2_DELETE_FAILED",response.status);}
    finally{await response.body?.cancel().catch(()=>{});}
    if(await stat(key)!==null)refuse("BUILD_MEDIA_R2_DELETE_UNVERIFIED");
  }
  async function listMail(prefix:string) {
    const response = await signedRequest({ method:"GET", key:prefix, mailInventory:true,
      multipart:{query:{"list-type":"2",prefix,"max-keys":"128"}} });
    try {
      if (response.status!==200) refuse("MAIL_INVENTORY_UNAVAILABLE");
      const body=await xml(response,131072);
      const rows=[...body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)];
      const one=(raw:string,field:string) => {
        const matches=[...raw.matchAll(new RegExp("<"+field+">([^<]*)</"+field+">","g"))];
        if(matches.length!==1)refuse("MAIL_INVENTORY_INCOMPLETE");
        return matches[0][1];
      };
      if (!/<ListBucketResult(?:\s[^>]*)?>/.test(body) || !/<\/ListBucketResult>\s*$/.test(body) ||
          /<!|<Error|<CommonPrefixes|NextContinuationToken/.test(body) || one(body,"IsTruncated")!=="false" ||
          one(body,"Prefix")!==prefix || one(body,"Name")!==config.bucket || one(body,"KeyCount")!==String(rows.length) ||
          rows.length>128 || rows.length!==(body.match(/<Key>/g)??[]).length)
        refuse("MAIL_INVENTORY_INCOMPLETE");
      const seen=new Set<string>();
      return rows.map(([,raw])=>{
        const key=one(raw,"Key"),size=one(raw,"Size");
        if (!MAIL_PRIVATE_KEY.test(key) || !key.startsWith(prefix) || seen.has(key) ||
            !/^[1-9][0-9]{0,15}$/.test(size) || !Number.isSafeInteger(Number(size))) refuse("MAIL_INVENTORY_INVALID");
        seen.add(key);
        return {key,bytes:Number(size)};
      });
    } finally {await response.body?.cancel().catch(()=>{});}
  }
  return {store, listMail, readChunks, putPublishChunks, stat, removeNative, removeThumbnail, multipart, async replace(input: Parameters<BuildMediaPrivateObjectStore["putIfAbsent"]>[0]) { await put(input, true); }};
}
