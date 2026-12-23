import {ManagedBinaryRevisionError,validateManagedBinaryRevision,type ManagedBinaryBinding,type ManagedBinaryRevision,type ManagedBinaryScope} from "./managedBinaryRevision";

/** Native uploads and optimized derivatives share one provenance lookup.
 * An original's identity is NOT a filename, a matching digest, or a variant ID.
 * Use only the validated immutable source manifest; do not infer links from
 * uncommitted upload journals or objects that happen to have identical bytes. */
export function managedSourceAssetIdentity(binding:ManagedBinaryBinding){
  return {assetId:binding.variant?.sourceAssetId??binding.assetId,sha256:binding.variant?.sourceSha256??binding.sha256};
}
export function indexManagedSourceAssets(input:Readonly<{scope:ManagedBinaryScope;previous:ManagedBinaryRevision;baseVersion:number}>){
  const revision=validateManagedBinaryRevision(input.previous,input.scope,input.baseVersion);
  const byAssetId=new Map<string,{sha256:string;bindings:ManagedBinaryBinding[]}>();
  const byNodeId=new Map<string,ManagedBinaryBinding>();
  for(const binding of revision.bindings){
    const {assetId,sha256}=managedSourceAssetIdentity(binding);
    const existing=byAssetId.get(assetId);
    if(existing){
      if(existing.sha256!==sha256)throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_LINKS_INVALID");
      existing.bindings.push(binding);
    }else byAssetId.set(assetId,{sha256,bindings:[binding]});
    byNodeId.set(binding.nodeId,binding);
  }
  return {byAssetId,byNodeId};
}
