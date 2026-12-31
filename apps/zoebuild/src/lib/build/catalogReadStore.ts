import "server-only";
import {readCatalogObject} from "@zoeskoul/storage-client/client";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";

/** Only for existing ready, owner-authorized catalog reads. Never a writer or
 * a substitute for pinned historical managed-revision/retirement authority. */
export function createZoeBuildCatalogReadStore(scope:Readonly<{ownerId:string;buildProjectId:string}>,kind:"original"|"variant"="original"):ReturnType<typeof createZoeBuildPrivateR2ObjectStore>{
  const {ownerId,buildProjectId}=scope;
  if(process.env.ZOESTORAGE_INTERNAL_URL===undefined)
    return kind==="variant"?createZoeBuildPrivateR2VariantStore():createZoeBuildPrivateR2ObjectStore();
  return {
    read(key:string){return readCatalogObject({kind,ownerId,buildProjectId,key});},
    async putIfAbsent():Promise<never>{throw Error("STORAGE_CATALOG_READ_ONLY");}
  };
}
