import "server-only";
// Preserve the secret boundary for existing server routes and workers.
import {remoteMediaStore,streamRevision,measureObject} from "@zoeskoul/storage-client/client";
import {
  createZoeBuildPrivateR2ObjectStore as localPrivateR2ObjectStore,
  createZoeBuildOriginalMultipartStore,
  createZoeBuildManagedBinaryChunkReader as localManagedBinaryChunkReader,
  createZoeBuildMediaInventoryReader as localMediaInventoryReader,
  createZoeBuildThumbnailInventoryReader,
  createZoeBuildPublishInventoryReader as localPublishInventoryReader,
  createZoeBuildNativeReclamationStore,
  createZoeBuildThumbnailReclamationStore,
  createZoeBuildPrivateR2VariantStore as localPrivateR2VariantStore,
  createZoeBuildPrivateR2ThumbnailStore,
  createZoeBuildPrivateR2PublishBundleStore
} from "@zoeskoul/build-application/cloudflare-r2-server-config";

export {createZoeBuildOriginalMultipartStore,createZoeBuildNativeReclamationStore,createZoeBuildThumbnailReclamationStore,
  createZoeBuildPrivateR2ThumbnailStore,createZoeBuildPrivateR2PublishBundleStore,createZoeBuildThumbnailInventoryReader};
const delegated=()=>process.env.ZOESTORAGE_INTERNAL_URL!==undefined;
export const createZoeBuildPrivateR2ObjectStore=()=>delegated()?remoteMediaStore('original'):localPrivateR2ObjectStore();
export const createZoeBuildPrivateR2VariantStore=()=>delegated()?remoteMediaStore('variant'):localPrivateR2VariantStore();
export const createZoeBuildManagedBinaryChunkReader=()=>delegated()?{readChunks:streamRevision}:localManagedBinaryChunkReader();
const meter=(ownerId:string)=>({stat:(key:string,verifyDigest=false)=>measureObject({ownerId,key,verifyDigest})});
export const createZoeBuildMediaInventoryReader=(ownerId:string)=>delegated()?meter(ownerId):localMediaInventoryReader();
export function createZoeBuildPublishInventoryReader(ownerId:string){
  const mode=process.env.ZOEBUILD_PUBLICATION_STORAGE_MODE;
  if(mode==='remote')return meter(ownerId);
  if(mode!==undefined&&mode!=='local')throw Error('STORAGE_PUBLICATION_CONFIGURATION');
  return localPublishInventoryReader();
}
