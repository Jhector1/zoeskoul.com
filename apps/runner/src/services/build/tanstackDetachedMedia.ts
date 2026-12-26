import {createHash} from "node:crypto";
import {
  BuildExecutorContractError, parseDetachedTanstackBuildRequest,
  type DetachedTanstackBuildRequest, type DetachedTanstackBinaryDescriptor,
  type ProductionBuildJobRequestV1, type BuildExecutorBinaryFile,
} from "@zoeskoul/build-executor-contracts";

// Only this module can mark a successfully reconstructed, immutable request.
// Never infer internal provenance from an HTTP body or a serialized flag.
// The immutable parsed manifest describes precisely the bytes we verified.
// Keep it with the frozen request to avoid re-scanning its full base64 data
// on each fresh authorization. This never caches the authorization result.
const resolvedSources = new WeakMap<object,DetachedTanstackBuildRequest>();
export function resolvedDetachedManifest(request: object) {
  return resolvedSources.get(request);
}
export function isResolvedDetachedTanstackSource(request: object): boolean {
  return resolvedSources.has(request);
}

/** Internal resolver for the existing workspace materializer, NOT an HTTP
 * authorization boundary. The caller must first authenticate and authorize
 * the exact immutable saved revision or isolated build candidate. The reader
 * must be scoped to that authorization, not to a caller-supplied URL/key.
 * Every returned byte is checked before any workspace mutation. */
export async function resolveDetachedTanstackBuildSource(input: unknown,
  readAuthorizedBinary: (source: DetachedTanstackBuildRequest,
    file: DetachedTanstackBinaryDescriptor) => Promise<Uint8Array>,
  allowUncommitted = false,
): Promise<ProductionBuildJobRequestV1> {
  const parsed = parseDetachedTanstackBuildRequest(input, allowUncommitted);
  const source = Object.freeze({...parsed,
    files:Object.freeze(parsed.files.map(file=>Object.freeze({...file}))),
    binaryManifest:Object.freeze(parsed.binaryManifest.map(file=>Object.freeze({...file})))});
  const binaryFiles: BuildExecutorBinaryFile[] = [];
  // Bounded and sequential; no parallel unbounded reads, global cache or
  // fallback to unverified data. Reader transport must itself cap its body.
  for (const file of source.binaryManifest) {
    const raw = await readAuthorizedBinary(source,file);
    if (!(raw instanceof Uint8Array) || raw.byteLength !== file.sizeBytes)
      throw new BuildExecutorContractError("Detached media length mismatch.");
    // Hash and encode synchronously from the exact byte view. Avoid copying an
    // entire detached media asset while the received frame is still resident.
    // Retain the defensive copy for shared backing stores, which another thread
    // could mutate between the checksum and encoding operations.
    const bytes = raw.buffer instanceof ArrayBuffer
      ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
      : Buffer.from(raw);
    if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== file.checksum)
      throw new BuildExecutorContractError("Detached media checksum mismatch.");
    binaryFiles.push({...file,encoding:"base64",data:bytes.toString("base64")});
  }
  const {transport: _transport,binaryManifest: _manifest,...text} = source;
  // This is a private materialized source, never the legacy inline HTTP body.
  const resolved: ProductionBuildJobRequestV1 = Object.freeze({...text,
    ...(binaryFiles.length ? {binaryFiles:Object.freeze(binaryFiles.map(file=>Object.freeze(file)))} : {})});
  resolvedSources.set(resolved,source);
  return resolved;
}

/** Reuse only exact bytes from the Runner-owned prior lease snapshot. This
 * does NOT attest the new revision: the normal pre/post source authority
 * checks are still required. Mismatch returns null; integrity errors throw. */
export async function reuseDetachedTanstackLeaseMedia(input: DetachedTanstackBuildRequest,
  previous: ProductionBuildJobRequestV1): Promise<ProductionBuildJobRequestV1 | null> {
  const request = parseDetachedTanstackBuildRequest(input);
  if (previous.buildProjectId !== request.buildProjectId ||
      previous.sourceVersion >= request.sourceVersion) return null;
  const prior = new Map((previous.binaryFiles ?? []).map(file => [file.path,file]));
  if (request.binaryManifest.some(file => {
    const old = prior.get(file.path);
    return !old || old.mimeType !== file.mimeType || old.sizeBytes !== file.sizeBytes || old.checksum !== file.checksum;
  })) return null;
  return resolveDetachedTanstackBuildSource(request,async (_source,file) => {
    const old = prior.get(file.path)!;
    if (old.encoding !== "base64" || old.data.length !== 4 * Math.ceil(file.sizeBytes / 3))
      throw new Error("Invalid prior lease media.");
    const bytes = Buffer.from(old.data,"base64");
    if (bytes.toString("base64") !== old.data) throw new Error("Invalid prior lease media.");
    return bytes;
  });
}
