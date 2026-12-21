import {createHash} from "node:crypto";
import {describe,expect,it} from "vitest";
import {managedAssetFromVerifiedVariant} from "./managedBinaryVariantBinding";
import {planNextManagedBinaryRevision,validateServerVerifiedBinaryAsset,validateManagedBinaryPath} from "./managedBinaryRevision";
import {stripVerifiedManagedBinaryWorkspace,hydrateVerifiedManagedBinaryWorkspace,type ManagedWorkspaceNode} from "./managedBinaryWorkspace";
import {assertCommittedManagedBinaryIntents} from "./managedBinaryPrismaPolicy";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
// Byte fixtures exercise binding and hydration only, not decoder validity.
const bytes=Uint8Array.from([1,2,3,4]);
const sha256=createHash("sha256").update(bytes).digest("hex");
const sourceAssetId=`asset_${"a".repeat(32)}`,sourceSha256="b".repeat(64);
function row(profileId:string,mimeType:string){
  const identity=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${sourceAssetId}/${sourceSha256}/${profileId}`;
  return {...scope,identity,sourceAssetId,sourceSha256,profileId,mimeType,sha256,byteLength:bytes.length,objectKey:`${identity}/${sha256}`};
}
const image=row("image-card-v1","image/webp"),video=row("video-mobile-v1","video/mp4");
const asset=(variant=image)=>managedAssetFromVerifiedVariant({scope,variant,bytes});
const previous={...scope,sourceVersion:4,bindings:[]};
const plan=(variant=image,path="public/images/card.webp")=>{
  const a=asset(variant);return planNextManagedBinaryRevision({scope,previous,baseVersion:4,nextVersion:5,files:[{nodeId:"node_0001",path,assetId:a.assetId}],newlyStored:[a]});
};
describe("existing optimized object in canonical managed binary contract",()=>{
  it("keeps the exact existing R2 key with a stable distinct identity",()=>{
    expect(asset().objectKey).toBe(image.objectKey);expect(asset().assetId).toBe(asset().assetId);expect(asset().assetId).not.toBe(asset(video).assetId);
  });
  it("rejects foreign scope, key substitution, mismatched profile and bytes",()=>{
    for(const variant of [{...image,ownerId:"other_owner"},{...image,objectKey:video.objectKey},{...image,profileId:"video-mobile-v1"},{...image,sha256:"c".repeat(64)}])expect(()=>asset(variant)).toThrow();
    expect(()=>managedAssetFromVerifiedVariant({scope,variant:image,bytes:new Uint8Array(4)})).toThrow();
    expect(()=>validateServerVerifiedBinaryAsset({...asset(),variant:undefined},scope)).toThrow();
  });
  it("admits verified MP4 variants and scoped native import bindings",()=>{
    expect(plan(video,"public/videos/about.mp4").bindings[0].mimeType).toBe("video/mp4");
    expect(()=>validateManagedBinaryPath("public/videos/about.png","video/mp4")).toThrow();
    const native={...asset(video),variant:undefined,assetId:sourceAssetId,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${sourceAssetId}/${sha256}`};
    expect(validateServerVerifiedBinaryAsset(native,scope)).toEqual(native);
    expect(()=>validateServerVerifiedBinaryAsset({...native,ownerId:"foreign_owner"},scope)).toThrow();
    expect(()=>validateServerVerifiedBinaryAsset({...native,objectKey:"foreign/key"},scope)).toThrow();
  });
  it("round trips ordinary nodes through the existing stripped snapshot and hydration",async()=>{
    for (const [variant,folder,name] of [[image,"images","card.webp"],[video,"videos","about.mp4"]] as const){
      const revision=plan(variant,`public/${folder}/${name}`);
      const nodes:ManagedWorkspaceNode[]=[{id:"public_01",kind:"folder",name:"public",parentId:null},{id:"folder_01",kind:"folder",name:folder,parentId:"public_01"},{id:"node_0001",kind:"file",name,parentId:"folder_01",content:"",binary:{encoding:"base64",data:Buffer.from(bytes).toString("base64"),mimeType:variant.mimeType,sizeBytes:bytes.length,checksum:`sha256:${sha256}`}}];
      const workspace={nodes};const stored=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:5,workspace});
      expect(stored.workspace.nodes[2]).not.toHaveProperty("binary");
      const restored=await hydrateVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:5,stored,readObject:async key=>key===variant.objectKey?bytes:null});expect(restored).toEqual(workspace);
      await expect(hydrateVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:5,stored,readObject:async()=>new Uint8Array(4)})).rejects.toThrow("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE");
    }
  });
  it("retains the object on rename and leaves old revision intact on removal",()=>{
    const revision=plan();const next=planNextManagedBinaryRevision({scope,previous:revision,baseVersion:5,nextVersion:6,files:[{nodeId:"node_0001",path:"public/images/renamed.webp",assetId:asset().assetId}],newlyStored:[]});
    expect(next.bindings[0].objectKey).toBe(image.objectKey);expect(revision.bindings[0].path).toBe("public/images/card.webp");
    expect(planNextManagedBinaryRevision({scope,previous:next,baseVersion:6,nextVersion:7,files:[],newlyStored:[]}).bindings).toEqual([]);
  });
  it("keeps the durable upload-journal commit lane closed to catalog variants",()=>{
    expect(()=>assertCommittedManagedBinaryIntents(plan().bindings,scope,4,[])).toThrow("MANAGED_DB_VARIANT_COMMIT_NOT_ENABLED");
  });
});
