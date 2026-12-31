/** Server-only Cloudflare R2 binding for AI4B2. No client code imports this. */
import { readPrivateR2Configuration } from "./cloudflareR2ServerConfig";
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

  type BuildPublishBundleStore,
  type BuildThumbnailObjectStore,
} from "./cloudflareR2ObjectStore";
import type {BuildMediaPrivateObjectStore} from "./projectMediaStorage";

/** Trusted media service only: never invoked by generated code or an unauthenticated route. */
export function createZoeBuildPrivateR2ObjectStore(): BuildMediaPrivateObjectStore {
  return createCloudflareR2PrivateObjectStore(readPrivateR2Configuration("builder-media"));
}

/** Durable, quota-authorized multipart callers only. Never expose credentials or upload IDs to generated code. */
export function createZoeBuildOriginalMultipartStore(){
  return createCloudflareR2OriginalMultipartStore(readPrivateR2Configuration("builder-media"));
}

/** Only trusted, revision-authorized managed media consumers use this port. */
export function createZoeBuildManagedBinaryChunkReader(){
  return createCloudflareR2ManagedBinaryChunkReader(readPrivateR2Configuration("builder-media"));
}

/** Read-only private media metadata; only trusted owner-scoped catalog callers. */
export function createZoeBuildMediaInventoryReader() {
  return createCloudflareR2MediaInventoryReader(readPrivateR2Configuration("builder-media"));
}

/** Separate owner-scoped read-only reconciliation with bounded verified fallback. */
export function createZoeBuildThumbnailInventoryReader() {
  return createCloudflareR2ThumbnailInventoryReader(readPrivateR2Configuration("builder-media"));
}
export function createZoeBuildPublishInventoryReader() {
  return createCloudflareR2PublishInventoryReader(readPrivateR2Configuration("builder-publish"));
}

/** Server-owned, journal-authorized native reclamation only. */
export function createZoeBuildNativeReclamationStore() {
  return createCloudflareR2NativeReclamationStore(readPrivateR2Configuration("builder-media"));
}

/** Only the owner-confirmed durable deletion worker uses this exact-key port. */
export function createZoeBuildThumbnailReclamationStore(){
  return createCloudflareR2ThumbnailReclamationStore(readPrivateR2Configuration("builder-media"));
}

/** Separate trusted derivative namespace in the same private media bucket. */
export function createZoeBuildPrivateR2VariantStore(): BuildMediaPrivateObjectStore {
  return createCloudflareR2VariantStore(readPrivateR2Configuration("builder-media"));
}

/** Private project-thumbnail namespace; never part of generated project media. */
export function createZoeBuildPrivateR2ThumbnailStore(): BuildThumbnailObjectStore {
  return createCloudflareR2ThumbnailStore(readPrivateR2Configuration("builder-media"));
}

/** A separately provisioned private bucket for executable release bundles. */
export function createZoeBuildPrivateR2PublishBundleStore(): BuildPublishBundleStore {
  return createCloudflareR2PublishBundleStore(readPrivateR2Configuration("builder-publish"));
}
