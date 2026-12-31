/**
 * ZoeBuild AI4B1 — authenticated, immutable project media storage orchestration.
 *
 * No database, S3 SDK, R2 credentials, public URL or application classification
 * lives here. Trusted server adapters implement the ownership reader, private
 * object store and atomic metadata repository. Nothing here makes storage public.
 */
import {
  BUILD_MEDIA_LIMITS,
  isZoeBuildMediaByteLengthAllowed,
  ZOEBUILD_PROJECT_LIMITS,
  isPrivateVideoDimensions,
  isBuildMediaRasterProcessingEligible,
  isLocalOriginalVariantSource,
  isPrivateVideoDuration,
  buildMediaObjectKey,
  parseBuildMediaAsset,
  parseBuildMediaScope,
  type BuildMediaAsset,
  type BuildStoredAssetKind,
  PROJECT_FILE_MAX_BYTES, projectFileMimeForName,isWebsiteLibraryFileMime,hasPdfHeader,
  type BuildMediaProjectScope,
} from "@zoeskoul/build-contracts";

export const PRIVATE_VIDEO_MAX_BYTES = ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;

export class BuildMediaStorageError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BuildMediaStorageError";
  }
}

/** Must look up the current, non-archived CodeProject owner via BuildProject. */
export interface BuildMediaOwnershipReader {
  getActiveProjectOwnerId(buildProjectId: string): Promise<string | null>;
}

/**
 * Must implement conditional immutable create and private reads. Never overwrite.
 * "already-exists" is not proof of identical bytes; the service checks its digest.
 */
export interface BuildMediaPrivateObjectStore {
  putIfAbsent(input: Readonly<{
    key: string;
    bytes: Uint8Array;
    mimeType: string;
    sha256: string;
  }>): Promise<"created" | "already-exists">;
  read(key: string): Promise<Uint8Array | null>;
}

/** Persist immutable identity before remote I/O; only verified bytes may become ready. */
export interface BuildMediaMetadataRepository {
  find(scope: BuildMediaProjectScope, assetId: string): Promise<BuildMediaAsset | null>;
  reserve(asset: BuildMediaAsset): Promise<"pending" | "ready">;
  commit(asset: BuildMediaAsset): Promise<BuildMediaAsset>;
}

/** The server's actual image decoder, not AI-produced metadata. */
export interface BuildMediaImageInspector {
  inspect(bytes: Uint8Array): Promise<Readonly<{
    mimeType: string;
    width: number;
    height: number;
  }>>;
}

/** Never derive ownerId from a request field or generated code. */
export async function authorizeBuildMediaOwner(input: Readonly<{
  actorUserId: string;
  buildProjectId: string;
  ownership: BuildMediaOwnershipReader;
}>): Promise<BuildMediaProjectScope> {
  let proposed: BuildMediaProjectScope;
  try {
    proposed = parseBuildMediaScope({
      ownerId: input.actorUserId,
      buildProjectId: input.buildProjectId,
    });
  } catch {
    throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
  }
  const actualOwner = await input.ownership.getActiveProjectOwnerId(proposed.buildProjectId);
  if (actualOwner !== proposed.ownerId) {
    // Deliberately identical for absent, archived and someone else's project.
    throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
  }
  return proposed;
}

/** Tiny magic-header guard; actual dimensions and format come from a real decoder. */
export function assertBuildMediaImageSignature(bytes: Uint8Array, mimeType: string): void {
  const b = bytes;
  const match = (offset: number, values: readonly number[]) =>
    values.every((x, i) => b[offset + i] === x);
  let valid = false;
  if (mimeType === "image/png") {
    valid = b.length >= 24 && match(0, [137, 80, 78, 71, 13, 10, 26, 10]);
  } else if (mimeType === "image/jpeg") {
    valid = b.length >= 4 && match(0, [255, 216, 255]);
  } else if (mimeType === "image/webp") {
    valid = b.length >= 16 && match(0, [82, 73, 70, 70]) && match(8, [87, 69, 66, 80]);
  } else if (mimeType === "image/avif") {
    valid = b.length >= 16 && match(4, [102, 116, 121, 112]) &&
      (match(8, [97, 118, 105, 102]) || match(8, [97, 118, 105, 115]));
  }
  if (!valid) throw new BuildMediaStorageError("BUILD_MEDIA_SIGNATURE_INVALID");
}

async function sha256(bytes: Uint8Array): Promise<string> {
  // Copy before hashing: Buffer/pooled arrays may have a larger shared backing.
  const copy = Uint8Array.from(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join("");
}

function requireSameAsset(expected: BuildMediaAsset, actual: BuildMediaAsset): void {
  const identity: readonly (keyof BuildMediaAsset)[] = [
    "id", "objectKey", "sha256", "mimeType", "byteLength", "kind",
    "origin", "visibility", "width", "height", "durationMs", "altText",
    "providerId", "modelId", "state", "originalFileName",
  ];
  if (identity.some(key => expected[key] !== actual[key])) {
    throw new BuildMediaStorageError("BUILD_MEDIA_IMMUTABLE_CONFLICT");
  }
}

/**
 * Store a private image only after caller authentication, real decoding and SHA.
 * `assetId` is generated server-side and metadata comes from trusted provider
 * completion or authenticated upload processing, never directly from model text.
 * Retain the exact pending catalog row across an uncertain storage response.
 */
export async function ingestPrivateBuildMediaImage(input: Readonly<{
  actorUserId: string;
  buildProjectId: string;
  ownership: BuildMediaOwnershipReader;
  assetId: string;
  origin: "generated" | "uploaded";
  providerId: string | null;
  modelId: string | null;
  bytes: Uint8Array;
  altText: string | null;
  inspector: BuildMediaImageInspector;
  store: BuildMediaPrivateObjectStore;
  catalog: BuildMediaMetadataRepository;
}>): Promise<BuildMediaAsset> {
  const scope = await authorizeBuildMediaOwner({
    actorUserId: input.actorUserId, buildProjectId: input.buildProjectId,
    ownership: input.ownership,
  });
  if (!(input.bytes instanceof Uint8Array) ||
      !isZoeBuildMediaByteLengthAllowed({kind:"image",origin:input.origin,visibility:"private",mimeType:null,byteLength:input.bytes.byteLength}, "buffered-image")) {
    throw new BuildMediaStorageError("BUILD_MEDIA_SIZE_INVALID");
  }
  // Independent copy so caller cannot mutate content across asynchronous steps.
  const bytes = Uint8Array.from(input.bytes);
  const decoded = await input.inspector.inspect(bytes);
  assertBuildMediaImageSignature(bytes, decoded.mimeType);
  const digest = await sha256(bytes);
  const asset = parseBuildMediaAsset({
    id: input.assetId, scope, kind: "image", origin: input.origin,
    visibility: "private", state: "ready", sha256: digest,
    objectKey: buildMediaObjectKey(scope, input.assetId, digest),
    mimeType: decoded.mimeType, byteLength: bytes.byteLength,
    width: decoded.width, height: decoded.height, durationMs: null,
    altText: input.altText, providerId: input.providerId, modelId: input.modelId,
  }, scope);
  return commitPrivateAsset(input, scope, asset, bytes);
}

async function commitPrivateAsset(input: Readonly<{store: BuildMediaPrivateObjectStore; catalog: BuildMediaMetadataRepository}>,
  scope: BuildMediaProjectScope, asset: BuildMediaAsset, bytes: Uint8Array): Promise<BuildMediaAsset> {
  // No remote I/O until a project-owned immutable journal has committed.
  const reservation = await input.catalog.reserve(asset);
  if (reservation !== "pending" && reservation !== "ready") {
    throw new BuildMediaStorageError("BUILD_MEDIA_CATALOG_RESULT_INVALID");
  }
  if (reservation === "pending") {
    const result = await input.store.putIfAbsent({
      key: asset.objectKey, bytes, mimeType: asset.mimeType, sha256: asset.sha256,
    });
    if (result !== "created" && result !== "already-exists") {
      throw new BuildMediaStorageError("BUILD_MEDIA_STORE_RESULT_INVALID");
    }
  }
  // Even a newly created object is checked before exposing the ready row.
  const stored = await input.store.read(asset.objectKey);
  if (!stored || stored.byteLength !== bytes.byteLength || await sha256(stored) !== asset.sha256) {
    throw new BuildMediaStorageError(reservation === "ready" ?
      "BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE" : "BUILD_MEDIA_OBJECT_COLLISION");
  }
  const committed = parseBuildMediaAsset(await input.catalog.commit(asset), scope);
  requireSameAsset(asset, committed);
  return committed;
}

/** Generated or owner-uploaded video ingestion. The trusted inspector verifies MP4 structure and metadata;
 * no client-supplied duration or dimensions enter the catalog. */
export async function ingestPrivateBuildMediaVideo(input: Readonly<{
  actorUserId: string; buildProjectId: string; ownership: BuildMediaOwnershipReader;
  assetId: string; bytes: Uint8Array;
  store: BuildMediaPrivateObjectStore; catalog: BuildMediaMetadataRepository;
  inspector: {inspect(bytes: Uint8Array): Promise<Readonly<{mimeType: "video/mp4"; width: number; height: number; durationMs: number}>>};
}> & ({origin?: "generated";providerId:string;modelId:string;originalFileName?:never}|{origin:"uploaded";providerId:null;modelId:null;originalFileName:string})): Promise<BuildMediaAsset> {
  const scope = await authorizeBuildMediaOwner(input);
  if (!(input.bytes instanceof Uint8Array) ||
      !isZoeBuildMediaByteLengthAllowed({kind:"video",origin:input.origin??"generated",visibility:"private",mimeType:"video/mp4",byteLength:input.bytes.byteLength}, "buffered-video"))
    throw new BuildMediaStorageError("BUILD_MEDIA_SIZE_INVALID");
  const bytes = Uint8Array.from(input.bytes);
  const decoded = await input.inspector.inspect(bytes);
  if (decoded.mimeType !== "video/mp4" || !isPrivateVideoDimensions(input.origin??"generated",decoded.width,decoded.height) || !isPrivateVideoDuration(input.origin??"generated",decoded.durationMs) ||
      String.fromCharCode(...bytes.subarray(4,8)) !== "ftyp")
    throw new BuildMediaStorageError("BUILD_MEDIA_VIDEO_METADATA_INVALID");
  const digest = await sha256(bytes);
  const asset = parseBuildMediaAsset({id:input.assetId,scope,kind:"video",origin:input.origin??"generated",visibility:"private",state:"ready",
    ...(input.origin==="uploaded"?{originalFileName:input.originalFileName}:{}),
    sha256:digest,objectKey:buildMediaObjectKey(scope,input.assetId,digest),mimeType:decoded.mimeType,byteLength:bytes.length,
    width:decoded.width,height:decoded.height,durationMs:decoded.durationMs,altText:null,providerId:input.providerId,modelId:input.modelId},scope);
  return commitPrivateAsset(input,scope,asset,bytes);
}

/** Bounded opaque file validation. A header match is NOT document safety or parser validation.
 * Office/ZIP bytes are never expanded here. All files are served as attachments. */
export function assertPrivateProjectFile(bytes: Uint8Array, name: string, mimeType: string): void {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > PROJECT_FILE_MAX_BYTES ||
      projectFileMimeForName(name) !== mimeType || isWebsiteLibraryFileMime(mimeType)) throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
  if (mimeType === "application/pdf") {
    if (!hasPdfHeader(bytes)) throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
  } else if (mimeType === "application/zip" || mimeType.startsWith("application/vnd.openxmlformats-officedocument.")) {
    if (bytes.length < 4 || bytes[0] !== 80 || bytes[1] !== 75 ||
        !((bytes[2]===3 && bytes[3]===4) || (mimeType==="application/zip" && bytes[2]===5 && bytes[3]===6)))
      throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
  } else {
    try {
      const text = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
      if(text.includes("\u0000"))throw Error("binary");
      if(mimeType==="application/json")JSON.parse(text);
    } catch { throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID"); }
  }
}
/** Decoder port for bounded native website attachments. No MIME-only or
 * UTF-8 fallback for newly admitted binary types. Document callers need no port. */
export type PrivateWebsiteFileInspector=(bytes:Uint8Array,mimeType:string)=>Promise<{mimeType:string}>;
export async function inspectPrivateProjectFile(bytes:Uint8Array,name:string,mimeType:string,inspector?:PrivateWebsiteFileInspector):Promise<void>{
  if(!isWebsiteLibraryFileMime(mimeType)){assertPrivateProjectFile(bytes,name,mimeType);return;}
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>PROJECT_FILE_MAX_BYTES||projectFileMimeForName(name)!==mimeType||!inspector)throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
  const verified=await inspector(bytes,mimeType);
  if(verified.mimeType!==mimeType)throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
}
export async function ingestPrivateBuildProjectFile(input: Readonly<{
  actorUserId:string; buildProjectId:string; ownership:BuildMediaOwnershipReader;
  assetId:string; originalFileName:string; mimeType:string; bytes:Uint8Array;
  inspector?:PrivateWebsiteFileInspector;
  store:BuildMediaPrivateObjectStore; catalog:BuildMediaMetadataRepository;
}>): Promise<BuildMediaAsset> {
  const scope=await authorizeBuildMediaOwner(input);
  const bytes=Uint8Array.from(input.bytes);
  await inspectPrivateProjectFile(bytes,input.originalFileName,input.mimeType,input.inspector);
  const digest=await sha256(bytes);
  const asset=parseBuildMediaAsset({id:input.assetId,scope,kind:"file",origin:"uploaded",visibility:"private",state:"ready",
    originalFileName:input.originalFileName,sha256:digest,objectKey:buildMediaObjectKey(scope,input.assetId,digest),
    mimeType:input.mimeType,byteLength:bytes.length,width:null,height:null,durationMs:null,altText:null,providerId:null,modelId:null},scope);
  return commitPrivateAsset(input,scope,asset,bytes);
}

/** Never resolve private handles into public URLs or expose them without scope. */
type PrivateReadInput = Readonly<{
  actorUserId: string;
  buildProjectId: string;
  ownership: BuildMediaOwnershipReader;
  assetId: string;
  catalog: BuildMediaMetadataRepository;
  store: BuildMediaPrivateObjectStore;
}>;
export async function readPrivateBuildMediaImage(input: PrivateReadInput) {
  return readPrivateBuildMedia(input, "image");
}
export async function readPrivateBuildMedia(input: PrivateReadInput, expectedKind?: BuildStoredAssetKind) {
  return readPrivateBuildMediaBounded(input,expectedKind,false);
}
/** Trusted local variant work only. Never use this reader for HTTP delivery,
 * prompt attachments, generated app source, or external optimizer dispatch. */
export async function readPrivateBuildMediaForLocalVariant(input:PrivateReadInput){
  return readPrivateBuildMediaBounded(input,"image",true);
}
async function readPrivateBuildMediaBounded(input: PrivateReadInput, expectedKind: BuildStoredAssetKind|undefined, localOriginal:boolean): Promise<Readonly<{ asset: BuildMediaAsset; bytes: Uint8Array }> | null> {
  const asset=await authorizePrivateAsset(input,expectedKind,localOriginal);
  if(!asset)return null;
  const bytes = await input.store.read(asset.objectKey);
  if (!bytes || bytes.byteLength !== asset.byteLength || await sha256(bytes) !== asset.sha256) {
    throw new BuildMediaStorageError("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
  }
  if (asset.kind === "image") assertBuildMediaImageSignature(bytes, asset.mimeType);
  return { asset, bytes: Uint8Array.from(bytes) };
}

/** The same owner, identity and processing constraints apply to delegated reads. */
export async function authorizePrivateAsset(input: Omit<PrivateReadInput,"store">,expectedKind:BuildStoredAssetKind|undefined,localOriginal=false) {
  const scope = await authorizeBuildMediaOwner({
    actorUserId: input.actorUserId, buildProjectId: input.buildProjectId,
    ownership: input.ownership,
  });
  // Validate ID even if database adapter would otherwise ignore it.
  const keyProbe = buildMediaObjectKey(scope, input.assetId, "0".repeat(64));
  void keyProbe;
  const row = await input.catalog.find(scope, input.assetId);
  if (!row) return null;
  const asset = parseBuildMediaAsset(row, scope);
  if ((expectedKind && asset.kind !== expectedKind) || asset.visibility !== "private") {
    throw new BuildMediaStorageError("BUILD_MEDIA_PRIVATE_IMAGE_REQUIRED");
  }
  if (asset.kind === "video" && (asset.mimeType !== "video/mp4" || asset.byteLength > PRIVATE_VIDEO_MAX_BYTES))
    throw new BuildMediaStorageError("BUILD_MEDIA_VIDEO_METADATA_INVALID");
  if(localOriginal&&!isLocalOriginalVariantSource(asset))throw new BuildMediaStorageError("BUILD_MEDIA_LOCAL_VARIANT_SOURCE_INVALID");
  if (!localOriginal && !asset.managedOriginal && asset.origin === "uploaded" && asset.kind === "image" && !isBuildMediaRasterProcessingEligible(asset.width,asset.height))
    throw new BuildMediaStorageError("BUILD_MEDIA_ORIGINAL_PROCESSING_REQUIRED");
  if (asset.byteLength > BUILD_MEDIA_LIMITS.imageBytes) throw new BuildMediaStorageError("BUILD_MEDIA_SIZE_INVALID");
  return asset;
}
