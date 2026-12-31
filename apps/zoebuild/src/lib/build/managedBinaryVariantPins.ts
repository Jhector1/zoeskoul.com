import {variantKey} from "@zoeskoul/storage-core/keys";
/** Existing managed revision persistence policy for verified catalog derivatives. */
import {ManagedBinaryRevisionError,validateManagedBinaryRevision,type ManagedBinaryBinding,type ManagedBinaryRevision} from "./managedBinaryRevision";

type VariantRow=Readonly<{identity:string;ownerId:string;buildProjectId:string;sourceAssetId:string;sourceSha256:string;profileId:string;objectKey:string;sha256:string;mimeType:string;byteLength:number}>;
export type ManagedVariantPin=Readonly<{ownerId:string;buildProjectId:string;sourceVersion:number;variantIdentity:string;variantSha256:string}>;
function fail(code:string):never {throw new ManagedBinaryRevisionError(code);}
export function managedVariantIdentity(binding:ManagedBinaryBinding):string {
  const v=binding.variant;
  if (!v) return fail("MANAGED_DB_VARIANT_BINDING_INVALID");
  return variantKey(binding.ownerId,binding.buildProjectId,v.sourceAssetId,v.sourceSha256,v.profileId);
}
function expectedPins(input:ManagedBinaryRevision):ManagedVariantPin[] {
  const revision=validateManagedBinaryRevision(input,{ownerId:input.ownerId,buildProjectId:input.buildProjectId},input.sourceVersion);
  const pins=new Map<string,ManagedVariantPin>();
  for(const b of revision.bindings){
    if(!b.variant)continue;
    const variantIdentity=managedVariantIdentity(b);
    const prior=pins.get(variantIdentity);
    if(prior&&prior.variantSha256!==b.sha256)fail("MANAGED_DB_VARIANT_PIN_CONFLICT");
    pins.set(variantIdentity,{ownerId:revision.ownerId,buildProjectId:revision.buildProjectId,sourceVersion:revision.sourceVersion,variantIdentity,variantSha256:b.sha256});
  }
  return [...pins.values()];
}
/** Rows are read in the existing serializable source CAS transaction, not from a request. */
export function assertManagedVariantCatalog(revision:ManagedBinaryRevision,rows:readonly VariantRow[]):ManagedVariantPin[] {
  const pins=expectedPins(revision);
  const byId=new Map(rows.map(r=>[r.identity,r]));
  if(byId.size!==rows.length||byId.size!==pins.length)fail("MANAGED_DB_VARIANT_CATALOG_UNVERIFIED");
  for(const b of revision.bindings){
    if(!b.variant)continue;
    const row=byId.get(managedVariantIdentity(b));
    if(!row||row.ownerId!==revision.ownerId||row.buildProjectId!==revision.buildProjectId||row.sourceAssetId!==b.variant.sourceAssetId||row.sourceSha256!==b.variant.sourceSha256||row.profileId!==b.variant.profileId||row.objectKey!==b.objectKey||row.sha256!==b.sha256||row.mimeType!==b.mimeType||row.byteLength!==b.byteLength)fail("MANAGED_DB_VARIANT_CATALOG_UNVERIFIED");
  }
  return pins;
}
/** Historical pins are scope- and digest-bound; gallery status is not read authorization. */
export function assertManagedVariantPins(revision:ManagedBinaryRevision,actual:readonly ManagedVariantPin[]):void {
  const expected=expectedPins(revision);
  const byId=new Map(actual.map(p=>[p.variantIdentity,p]));
  if(byId.size!==actual.length||actual.length!==expected.length)fail("MANAGED_DB_VARIANT_PIN_MISMATCH");
  for(const p of expected){
    const row=byId.get(p.variantIdentity);
    if(!row||row.ownerId!==p.ownerId||row.buildProjectId!==p.buildProjectId||row.sourceVersion!==p.sourceVersion||row.variantSha256!==p.variantSha256)fail("MANAGED_DB_VARIANT_PIN_MISMATCH");
  }
}
