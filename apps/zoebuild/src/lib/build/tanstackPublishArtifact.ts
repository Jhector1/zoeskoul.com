import {publicationKey} from "@zoeskoul/storage-core/keys";
import {resolveVerificationPolicy} from "./operationVerificationPolicy";
import "server-only";
import { createHash } from "node:crypto";
import { PUBLISH_BUNDLE_BYTES_LIMIT, PUBLISH_UPLOAD_CHUNK_BYTES, type BuildMediaPrivateObjectStore, type BuildPublishBundleStore } from "@zoeskoul/build-application";
import type { ProductionBuildJobRequestV1, TanstackWorkerBuildExecutionResponseV1 } from "@zoeskoul/build-executor-contracts";
import { verifyTanstackWorkerBuildReceipt } from "./zoeTanstackWorkerReceipt";

// A compiled release candidate, NOT an active deployment. Only a trusted
// owner-scoped service may call this with a service-authenticated Runner response.
export type TanstackPublishArtifactReference = Readonly<{
  kind: "node-server-bundle-v1";
  ownerId: string;
  buildProjectId: string;
  sourceVersion: number;
  snapshotSha256: string;
  artifactSha256: string;
  objectSha256: string;
  objectKey: string;
  artifactBytes: number;
  artifactFiles: number;
}>;
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const ID = /^[A-Za-z0-9_-]{4,128}$/;
const HEX = /^[0-9a-f]{64}$/;
function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error("BUILD_PUBLISH_ARTIFACT_INVALID");
}
function objectKey(ref: Pick<TanstackPublishArtifactReference, "ownerId"|"buildProjectId"|"sourceVersion"|"artifactSha256"|"objectSha256">) {
  requireValid(ID.test(ref.ownerId) && ID.test(ref.buildProjectId) && Number.isSafeInteger(ref.sourceVersion) && ref.sourceVersion > 0 && HEX.test(ref.artifactSha256) && HEX.test(ref.objectSha256));
  return publicationKey(ref.ownerId,ref.buildProjectId,ref.sourceVersion,ref.artifactSha256,ref.objectSha256);
}

/** No browser artifacts, no source changes, no deployment-ready claims. */
export async function stageTanstackPublishArtifact(input: Readonly<{
  ownerId: string;
  reserveStorage?:(key:string,bytes:number)=>Promise<()=>Promise<unknown>>;
  request: ProductionBuildJobRequestV1;
  execution: TanstackWorkerBuildExecutionResponseV1;
  store: BuildMediaPrivateObjectStore & Partial<Pick<BuildPublishBundleStore,"readChunks" | "putChunksIfAbsent">>;
}>): Promise<TanstackPublishArtifactReference> {
  const {request, execution, store, ownerId} = input;
  requireValid(ID.test(ownerId) && ID.test(request.buildProjectId));
  const snapshotSha256 = sha(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles ?? []}));
  requireValid(execution?.result?.snapshotSha256 === snapshotSha256);
  const policy=resolveVerificationPolicy({boundary:"publication",sourceVersion:request.sourceVersion,files:request.files});
  requireValid(policy.kind==="runtime");
  const receipt = verifyTanstackWorkerBuildReceipt({request,execution,requireRuntimeReceipt:policy.requireRuntimeReceipt,
    requirePublicBinaryAssets:policy.requirePublicBinaryAssets});
  requireValid(receipt.runtimeSmoke?.state === "passed");
  // A compiled dist alone is not a deployable Node release. Fail before R2
  // writes if no exact runtime dependency tree was observed by the Runner.
  requireValid(receipt.runtimeDependencies);
  const artifact = execution.result.artifact;
  requireValid(artifact.files.every(file => file.path.length <= 1024));
  // Explicit field projection: never persist unknown Runner properties or raw source.
  const bundle = {kind:"node-server-bundle-v1",buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,snapshotSha256,
    runtimeDependencies:receipt.runtimeDependencies,
    artifact:{type:artifact.type,serverOutputPath:artifact.serverOutputPath,assetsOutputPath:artifact.assetsOutputPath,
      entrypoint:artifact.entrypoint,sha256:artifact.sha256,totalBytes:artifact.totalBytes,
      files:artifact.files.map(file=>({path:file.path,encoding:file.encoding,data:file.data}))}};
  // Preserve the original V1 field order and JSON escaping. Receipt validation
  // above proves file.data is canonical ASCII base64. Capture all metadata
  // synchronously so the two passes cannot observe a changed execution object.
  const {artifact: bundleArtifact, ...metadata} = bundle;
  const {files, ...artifactMetadata} = bundleArtifact;
  const prefix = JSON.stringify(metadata).slice(0,-1) + ',"artifact":' +
    JSON.stringify(artifactMetadata).slice(0,-1) + ',"files":[';
  const fileParts = files.map(({path, encoding, data}) => ({
    prefix: JSON.stringify({path, encoding}).slice(0,-1) + ',"data":"', data,
  }));
  function* chunks(): Generator<Uint8Array> {
    yield Buffer.from(prefix, "utf8");
    for (const [index,file] of fileParts.entries()) {
      yield Buffer.from((index ? "," : "") + file.prefix, "utf8");
      for (let offset=0;offset<file.data.length;offset+=PUBLISH_UPLOAD_CHUNK_BYTES)
        yield Buffer.from(file.data.slice(offset,offset+PUBLISH_UPLOAD_CHUNK_BYTES), "ascii");
      yield Buffer.from('"}');
    }
    yield Buffer.from("]}}");
  }
  const objectHash = createHash("sha256");
  let byteLength = 0;
  for (const chunk of chunks()) {
    byteLength += chunk.byteLength;
    requireValid(byteLength <= PUBLISH_BUNDLE_BYTES_LIMIT);
    objectHash.update(chunk);
  }
  const objectSha256 = objectHash.digest("hex");
  const identity = {ownerId,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,
    artifactSha256:receipt.artifactSha256,objectSha256};
  const key = objectKey(identity);
  const settle=await input.reserveStorage?.(key,byteLength);
  if (store.putChunksIfAbsent) {
    requireValid(store.readChunks);
    await store.putChunksIfAbsent({key,byteLength,sha256:objectSha256,chunks:chunks()});
  } else {
    // Retained recovery uses a read-only compatibility port that compares exact
    // V1 bytes and does not grant new write authority.
    const bytes = Buffer.concat(Array.from(chunks()),byteLength);
    await store.putIfAbsent({key,bytes,mimeType:"application/json",sha256:objectSha256});
  }
  if (store.readChunks) {
    const readbackHash=createHash("sha256");let length=0;
    for await(const chunk of store.readChunks(key)) {
      length+=chunk.byteLength;
      requireValid(length<=byteLength);
      readbackHash.update(chunk);
    }
    requireValid(length===byteLength && readbackHash.digest("hex")===objectSha256);
  } else {
    // Compatibility with exact-retained-bundle recovery and existing ports.
    const readback=await store.read(key);
    requireValid(readback && readback.byteLength===byteLength && sha(readback)===objectSha256);
  }
  await settle?.();
  return {kind:"node-server-bundle-v1",...identity,snapshotSha256,objectKey:key,
    artifactBytes:receipt.artifactBytes,artifactFiles:receipt.artifactFiles};
}
