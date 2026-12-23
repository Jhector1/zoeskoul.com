import {describe,expect,it} from "vitest";
import {managedVariantAssetId,type ManagedBinaryBinding,type ManagedBinaryRevision} from "./managedBinaryRevision";
import {indexManagedSourceAssets,managedSourceAssetIdentity} from "./managedSourceAssetLinks";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const assetId="asset_"+"a".repeat(32),sha256="b".repeat(64),variantSha="c".repeat(64);
const native:ManagedBinaryBinding={...scope,assetId,sha256,mimeType:"image/jpeg",byteLength:100,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`,nodeId:"node_native",path:"public/logo.jpg"};
const variantKey=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}/image-card-v1/${variantSha}`;
const variant:ManagedBinaryBinding={...scope,assetId:managedVariantAssetId(variantKey),sha256:variantSha,mimeType:"image/webp",byteLength:40,objectKey:variantKey,nodeId:"node_variant",path:"public/card.webp",variant:{sourceAssetId:assetId,sourceSha256:sha256,profileId:"image-card-v1"}};
const previous:ManagedBinaryRevision={...scope,sourceVersion:4,bindings:[native,variant]};
describe("canonical source asset provenance",()=>{
 it("resolves native and derived bindings by immutable original identity",()=>{
  const links=indexManagedSourceAssets({scope,previous,baseVersion:4});
  expect([...links.byAssetId.keys()]).toEqual([assetId]);
  expect(links.byAssetId.get(assetId)).toEqual({sha256,bindings:[native,variant]});
  expect(managedSourceAssetIdentity(links.byNodeId.get(variant.nodeId)!)).toEqual({assetId,sha256});
 });
 it("never infers provenance from identical bytes or filenames",()=>{
  const otherId="asset_"+"d".repeat(32),other={...native,assetId:otherId,nodeId:"node_other",path:"public/other/logo.jpg",objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${otherId}/${sha256}`};
  const links=indexManagedSourceAssets({scope,previous:{...previous,bindings:[...previous.bindings,other]},baseVersion:4});
  expect(links.byAssetId.size).toBe(2);expect(links.byAssetId.get(otherId)?.bindings).toEqual([other]);
 });
 it("rejects inconsistent original identity, stale revision and foreign scope",()=>{
  const nextSha="d".repeat(64),wrong={...native,sha256:nextSha,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${nextSha}`};
  expect(()=>indexManagedSourceAssets({scope,previous:{...previous,bindings:[wrong,variant]},baseVersion:4})).toThrow("MANAGED_REPLACEMENT_LINKS_INVALID");
  expect(()=>indexManagedSourceAssets({scope,previous,baseVersion:5})).toThrow("MANAGED_BINARY_REVISION_MISMATCH");
  expect(()=>indexManagedSourceAssets({scope:{...scope,ownerId:"other_owner"},previous,baseVersion:4})).toThrow();
 });
});
