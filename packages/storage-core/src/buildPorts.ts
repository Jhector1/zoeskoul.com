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

function localConfiguration(bucket:'builder-media'|'builder-publish'){
  const publication=process.env.ZOEBUILD_PUBLICATION_STORAGE_MODE
  if(process.env.ZOESTORAGE_INTERNAL_URL!==undefined||
    (bucket==='builder-publish'&&publication!==undefined&&publication!=='local')){
    throw Error('STORAGE_DIRECT_ACCESS_DISABLED')
  }
  return readPrivateR2Configuration(bucket)
}

/** Trusted media service only: never invoked by generated code or an unauthenticated route. */
export function createZoeBuildPrivateR2ObjectStore(): BuildMediaPrivateObjectStore {
  return createCloudflareR2PrivateObjectStore(localConfiguration("builder-media"));
}

/** Durable, quota-authorized multipart callers only. Never expose credentials or upload IDs to generated code. */
export function createZoeBuildOriginalMultipartStore(){
  return createCloudflareR2OriginalMultipartStore(localConfiguration("builder-media"));
}

/** Only trusted, revision-authorized managed media consumers use this port. */
export function createZoeBuildManagedBinaryChunkReader(){
  return createCloudflareR2ManagedBinaryChunkReader(localConfiguration("builder-media"));
}

/** Read-only private media metadata; only trusted owner-scoped catalog callers. */
export function createZoeBuildMediaInventoryReader() {
  return createCloudflareR2MediaInventoryReader(localConfiguration("builder-media"));
}

/** Separate owner-scoped read-only reconciliation with bounded verified fallback. */
export function createZoeBuildThumbnailInventoryReader() {
  return createCloudflareR2ThumbnailInventoryReader(localConfiguration("builder-media"));
}
export function createZoeBuildPublishInventoryReader() {
  return createCloudflareR2PublishInventoryReader(localConfiguration("builder-publish"));
}

/** Server-owned, journal-authorized native reclamation only. */
export function createZoeBuildNativeReclamationStore() {
  return createCloudflareR2NativeReclamationStore(localConfiguration("builder-media"));
}

/** Only the owner-confirmed durable deletion worker uses this exact-key port. */
export function createZoeBuildThumbnailReclamationStore(){
  return createCloudflareR2ThumbnailReclamationStore(localConfiguration("builder-media"));
}

/** Separate trusted derivative namespace in the same private media bucket. */
export function createZoeBuildPrivateR2VariantStore(): BuildMediaPrivateObjectStore {
  return createCloudflareR2VariantStore(localConfiguration("builder-media"));
}

/** Private project-thumbnail namespace; never part of generated project media. */
export function createZoeBuildPrivateR2ThumbnailStore(): BuildThumbnailObjectStore {
  return createCloudflareR2ThumbnailStore(localConfiguration("builder-media"));
}

/** A separately provisioned private bucket for executable release bundles. */
export function createZoeBuildPrivateR2PublishBundleStore(): BuildPublishBundleStore {
  return createCloudflareR2PublishBundleStore(localConfiguration("builder-publish"));
}
