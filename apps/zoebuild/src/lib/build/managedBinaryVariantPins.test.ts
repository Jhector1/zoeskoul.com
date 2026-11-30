import {describe,it,expect} from "vitest";
import {managedVariantAssetId,type ManagedBinaryRevision} from "./managedBinaryRevision";
import {assertManagedVariantCatalog,assertManagedVariantPins} from "./managedBinaryVariantPins";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const sourceAssetId=`asset_${"a".repeat(32)}`,sourceSha256="b".repeat(64),sha256="c".repeat(64),profileId="image-card-v1";
const identity=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${sourceAssetId}/${sourceSha256}/${profileId}`;
const row={...scope,identity,sourceAssetId,sourceSha256,profileId,sha256,objectKey:`${identity}/${sha256}`,mimeType:"image/webp",byteLength:123};
const binding={...scope,assetId:managedVariantAssetId(row.objectKey),objectKey:row.objectKey,sha256,mimeType:row.mimeType,byteLength:row.byteLength,variant:{sourceAssetId,sourceSha256,profileId},path:"public/images/card.webp",nodeId:"node_test"};
const revision:ManagedBinaryRevision={...scope,sourceVersion:7,bindings:[binding]};
const pin={...scope,sourceVersion:7,variantIdentity:identity,variantSha256:sha256};
describe("MEDIA4E2R2 catalog pins in the original managed revision",()=>{
  it("pins exact existing catalog identity and digest",()=>{
    expect(assertManagedVariantCatalog(revision,[row])).toEqual([pin]);
    assertManagedVariantPins(revision,[pin]);
  });
  it("deduplicates paths but pins every distinct revision",()=>{
    expect(assertManagedVariantCatalog({...revision,sourceVersion:8,bindings:[binding,{...binding,nodeId:"node_test2",path:"public/images/other.webp"}]},[row])).toEqual([{...pin,sourceVersion:8}]);
  });
  it("preserves the ordinary upload lane without catalog lookups",()=>{
    expect(assertManagedVariantCatalog({...revision,bindings:[]},[])).toEqual([]);
  });
  it("refuses missing, foreign, duplicate or altered catalog records",()=>{
    for(const rows of [[],[row,row],[{...row,ownerId:"other_owner"}],[{...row,buildProjectId:"other_project"}],[{...row,sourceAssetId:"different"}],[{...row,sourceSha256:"d".repeat(64)}],[{...row,profileId:"image-hero-v1"}],[{...row,objectKey:row.objectKey+"x"}],[{...row,sha256:"d".repeat(64)}],[{...row,mimeType:"image/jpeg"}],[{...row,byteLength:124}]]){
      expect(()=>assertManagedVariantCatalog(revision,rows)).toThrow("MANAGED_DB_VARIANT_CATALOG_UNVERIFIED");
    }
  });
  it("requires the exact historical pin set, including scope, revision and checksum",()=>{
    for(const pins of [[],[pin,pin],[{...pin,ownerId:"other_owner"}],[{...pin,buildProjectId:"other_project"}],[{...pin,sourceVersion:8}],[{...pin,variantSha256:"d".repeat(64)}],[{...pin,variantIdentity:identity+"x"}]]){
      expect(()=>assertManagedVariantPins(revision,pins)).toThrow("MANAGED_DB_VARIANT_PIN_MISMATCH");
    }
  });
  it("deleting a head reference does not mutate its historical pin",()=>{
    expect(assertManagedVariantCatalog({...revision,sourceVersion:8,bindings:[]},[])).toEqual([]);
    assertManagedVariantPins(revision,[pin]);
  });
});
