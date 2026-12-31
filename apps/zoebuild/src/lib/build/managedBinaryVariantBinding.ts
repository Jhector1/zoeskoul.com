import {variantKey} from "@zoeskoul/storage-core/keys";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
/** Server-side bridge from an already verified derivative to the existing managed
 * revision manifest. No source mutation, provider dispatch, uploads or journal writes.
 * The current durable commit port deliberately still rejects non-journal bindings.
 */
import {createHash} from "node:crypto";
import {managedVariantAssetId,validateServerVerifiedBinaryAsset,ManagedBinaryRevisionError,type ManagedBinaryScope,type ServerVerifiedBinaryAsset} from "./managedBinaryRevision";

type CatalogVariant = Readonly<{
  identity:string;ownerId:string;buildProjectId:string;sourceAssetId:string;
  sourceSha256:string;profileId:string;objectKey:string;sha256:string;mimeType:string;byteLength:number;
}>;

/** Call only with a row returned by the authorized private variant read service.
 * Bytes are independently pinned again here. Nothing from a request supplies a key.
 * Keep the canonical per-file admission budget until lazy hydration is supported.
 */
export function managedAssetFromVerifiedVariant(input:Readonly<{
  scope:ManagedBinaryScope;variant:CatalogVariant;bytes:Uint8Array;
}>):ServerVerifiedBinaryAsset {
  const {scope,variant,bytes}=input;
  const expectedIdentity=variantKey(scope.ownerId,scope.buildProjectId,variant.sourceAssetId,variant.sourceSha256,variant.profileId);
  if (variant.identity!==expectedIdentity || variant.ownerId!==scope.ownerId || variant.buildProjectId!==scope.buildProjectId ||
      !(bytes instanceof Uint8Array) || bytes.byteLength!==variant.byteLength || bytes.byteLength<1 || bytes.byteLength>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes ||
      createHash("sha256").update(bytes).digest("hex")!==variant.sha256) {
    throw new ManagedBinaryRevisionError("MANAGED_BINARY_VARIANT_UNVERIFIED");
  }
  return validateServerVerifiedBinaryAsset({
    ...scope,assetId:managedVariantAssetId(variant.objectKey),objectKey:variant.objectKey,
    sha256:variant.sha256,mimeType:variant.mimeType,byteLength:variant.byteLength,
    variant:{sourceAssetId:variant.sourceAssetId,sourceSha256:variant.sourceSha256,profileId:variant.profileId},
  },scope);
}
