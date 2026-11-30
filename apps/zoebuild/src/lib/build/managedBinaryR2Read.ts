import "server-only";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
/** Only called with a key from a validated managed manifest. The original
 * hydrator verifies the exact length and digest after this namespace dispatch. */
export async function readManagedBinaryR2Object(key:string):Promise<Uint8Array|null> {
  if(key.startsWith("project-media-variants/"))return createZoeBuildPrivateR2VariantStore().read(key);
  if(key.startsWith("project-media/"))return createZoeBuildPrivateR2ObjectStore().read(key);
  throw Error("MANAGED_BINARY_OBJECT_NAMESPACE_INVALID");
}
