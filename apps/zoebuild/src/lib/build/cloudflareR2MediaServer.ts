/** Server-only Cloudflare R2 binding for AI4B2. No client code imports this. */
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createCloudflareR2PrivateObjectStore,
  createCloudflareR2OriginalMultipartStore,
  createCloudflareR2MediaInventoryReader,
  createCloudflareR2ManagedBinaryChunkReader,
  createCloudflareR2ThumbnailInventoryReader,
  createCloudflareR2ThumbnailReclamationStore,
  createCloudflareR2PublishInventoryReader,
  createCloudflareR2NativeReclamationStore,
  createCloudflareR2VariantStore,
  createCloudflareR2ThumbnailStore,
  createCloudflareR2PublishBundleStore,
  type BuildMediaR2Configuration,
  type BuildMediaPrivateObjectStore,
  type BuildPublishBundleStore,
  type BuildThumbnailObjectStore,
} from "@zoeskoul/build-application";

const FILE_NAME = "zoebuild-media-r2.json";

/** Trusted media service only: never invoked by generated code or an unauthenticated route. */
export function createZoeBuildPrivateR2ObjectStore(): BuildMediaPrivateObjectStore {
  return createCloudflareR2PrivateObjectStore(readPrivateR2Configuration(FILE_NAME));
}

/** Durable, quota-authorized multipart callers only. Never expose credentials or upload IDs to generated code. */
export function createZoeBuildOriginalMultipartStore(){
  return createCloudflareR2OriginalMultipartStore(readPrivateR2Configuration(FILE_NAME));
}

/** Only trusted, revision-authorized managed media consumers use this port. */
export function createZoeBuildManagedBinaryChunkReader(){
  return createCloudflareR2ManagedBinaryChunkReader(readPrivateR2Configuration(FILE_NAME));
}

/** Read-only private media metadata; only trusted owner-scoped catalog callers. */
export function createZoeBuildMediaInventoryReader() {
  return createCloudflareR2MediaInventoryReader(readPrivateR2Configuration(FILE_NAME));
}

/** Separate owner-scoped read-only reconciliation with bounded verified fallback. */
export function createZoeBuildThumbnailInventoryReader() {
  return createCloudflareR2ThumbnailInventoryReader(readPrivateR2Configuration(FILE_NAME));
}
export function createZoeBuildPublishInventoryReader() {
  return createCloudflareR2PublishInventoryReader(readPrivateR2Configuration("zoebuild-publish-r2.json"));
}

/** Server-owned, journal-authorized native reclamation only. */
export function createZoeBuildNativeReclamationStore() {
  return createCloudflareR2NativeReclamationStore(readPrivateR2Configuration(FILE_NAME));
}

/** Only the owner-confirmed durable deletion worker uses this exact-key port. */
export function createZoeBuildThumbnailReclamationStore(){
  return createCloudflareR2ThumbnailReclamationStore(readPrivateR2Configuration(FILE_NAME));
}

/** Separate trusted derivative namespace in the same private media bucket. */
export function createZoeBuildPrivateR2VariantStore(): BuildMediaPrivateObjectStore {
  return createCloudflareR2VariantStore(readPrivateR2Configuration(FILE_NAME));
}

/** Private project-thumbnail namespace; never part of generated project media. */
export function createZoeBuildPrivateR2ThumbnailStore(): BuildThumbnailObjectStore {
  return createCloudflareR2ThumbnailStore(readPrivateR2Configuration(FILE_NAME));
}

/** A separately provisioned private bucket for executable release bundles. */
export function createZoeBuildPrivateR2PublishBundleStore(): BuildPublishBundleStore {
  return createCloudflareR2PublishBundleStore(readPrivateR2Configuration("zoebuild-publish-r2.json"));
}

function readPrivateR2Configuration(fileName: string): BuildMediaR2Configuration {
  const path = join(homedir(), ".zoeskoul", "secrets", fileName);
  // O_NOFOLLOW + fstat eliminate a symlink swap between path and read.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let raw: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid())) {
      throw new Error("BUILD_MEDIA_R2_SECRET_FILE_UNSAFE");
    }
    if (stat.size > 4096) throw new Error("BUILD_MEDIA_R2_SECRET_FILE_UNSAFE");
    raw = readFileSync(fd, {encoding: "utf8"});
  } finally { closeSync(fd); }
  if (raw.length > 4096) throw new Error("BUILD_MEDIA_R2_SECRET_FILE_UNSAFE");
  let config: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error("invalid");
    config = parsed as Record<string, unknown>;
  } catch { throw new Error("BUILD_MEDIA_R2_SECRET_FILE_INVALID"); }
  const names = ["accountId", "bucket", "accessKeyId", "secretAccessKey"];
  if (Object.keys(config).sort().join(",") !== names.sort().join(",")) {
    throw new Error("BUILD_MEDIA_R2_SECRET_FILE_INVALID");
  }
  return {
    accountId: String(config.accountId),
    bucket: String(config.bucket),
    accessKeyId: String(config.accessKeyId),
    secretAccessKey: String(config.secretAccessKey),
  };
}
