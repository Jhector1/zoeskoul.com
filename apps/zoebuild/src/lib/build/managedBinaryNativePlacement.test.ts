import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {hasUnpublishedZoeMediaReferences} from "./zoeMediaPreviewReference";
import {verifyAppliedZoeNativeMediaEdits} from "./zoeMediaPlacement";
import {prepareManagedNativePlacement,readNativePlacementReferences} from "./managedBinaryNativePlacement";
import {stageCanonicalFullIDEImages} from "./managedBinaryStaging";
import {prepareAndCommitManagedBinaryRevision,loadHydratedManagedBinaryRevision,type ManagedBinaryAtomicCommit,type ManagedBinaryAtomicSourcePort} from "./managedBinaryCommit";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const prior={...scope,sourceVersion:4,bindings:[]};
function fixture(profileId="video-mobile-v1",size=32){
  const mimeType=profileId.startsWith("image")?"image/webp":"video/mp4";
  const ext=mimeType==="image/webp"?"webp":"mp4";
  const bytes=new Uint8Array(size);bytes.set(mimeType==="image/webp"?[82,73,70,70,0,0,0,0,87,69,66,80]:[0,0,0,24,102,116,121,112]);
  const sha256=createHash("sha256").update(bytes).digest("hex"),sourceAssetId=`asset_${"a".repeat(32)}`,sourceSha256="b".repeat(64);
  const identity=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${sourceAssetId}/${sourceSha256}/${profileId}`;
  const path=`__zoebuild_media/v1/${sourceAssetId}/${profileId}/${sha256}.${ext}`;
  const workspace:WorkspaceStateV2={version:2,language:"web",stdin:"",leftPct:30,expanded:[],openTabs:["node_entry"],entryFileId:"node_entry",activeFileId:"node_entry",nodes:[{id:"node_entry",kind:"file",name:"index.tsx",parentId:null,content:`const src = import.meta.env.BASE_URL + '${path}';`,createdAt:1,updatedAt:1},{id:"node_public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1}]};
  const reference=readNativePlacementReferences(workspace)[0]!;
  const selected={reference,variant:{...scope,identity,sourceAssetId,sourceSha256,profileId,sha256,mimeType,byteLength:bytes.length,objectKey:`${identity}/${sha256}`},bytes};
  return {workspace,selected,make:()=>prepareManagedNativePlacement({scope,workspace,variants:[selected],timestamp:2})};
}
function noUpload(){return vi.fn(async()=>{throw Error("UNEXPECTED_UPLOAD");});}
describe("native optimized media placement on existing FullIDE and source writer contracts",()=>{
  it("adds ordinary public nodes, preserves existing folders and rewrites exact source literals",()=>{
    const f=fixture("image-card-v1"),r=f.make();
    expect(r.workspace.nodes.filter(n=>n.name==="public")).toHaveLength(1);
    expect(r.workspace.nodes.find(n=>n.id==="node_public")).toEqual(f.workspace.nodes[1]);
    expect(r.workspace.nodes.some(n=>n.kind==="file"&&n.name.endsWith(".webp"))).toBe(true);
    expect(readNativePlacementReferences(r.workspace)).toEqual([]);expect(readNativePlacementReferences(f.workspace)).toHaveLength(1);
    expect(r.workspace.activeFileId).toBe(f.workspace.activeFileId);
  });
  it("uses the existing atomic commit and hydrator without uploading a multi-megabyte video",async()=>{
    const f=fixture("video-mobile-v1",2*1024*1024),r=f.make(),upload=noUpload(),journal=noUpload();
    const records:ManagedBinaryAtomicCommit<WorkspaceStateV2>[]=[];
    const port:ManagedBinaryAtomicSourcePort<WorkspaceStateV2>={async commitOwnedRevision(value){records.push(value);return {kind:"committed",sourceVersion:5};},async readOwnedRevision(){const record=records[0];return record?{kind:"managed",snapshot:record.snapshot,revision:record.revision}:null;}};
    expect(await prepareAndCommitManagedBinaryRevision({scope,baseVersion:4,previous:prior,...r,upload,journal,port})).toEqual({sourceVersion:5,stagedAssets:0});
    expect(upload).not.toHaveBeenCalled();expect(journal).not.toHaveBeenCalled();
    expect(records[0]?.revision.bindings[0]?.objectKey).toBe(f.selected.variant.objectKey);
    expect(records[0]?.snapshot.workspace.nodes.find(n=>n.id===r.verifiedVariants[0]!.nodeId)).not.toHaveProperty("binary");
    expect(await loadHydratedManagedBinaryRevision({scope,sourceVersion:5,port,readObject:async()=>f.selected.bytes})).toEqual(r.workspace);
  });
  it("retains a managed MP4 on rename and removes only its next-revision binding on deletion",async()=>{
    const r=fixture().make(),upload=noUpload(),journal=noUpload();
    const first=await stageCanonicalFullIDEImages({scope,previous:prior,baseVersion:4,nodes:r.workspace.nodes,verifiedVariants:r.verifiedVariants,upload,journal});
    const id=r.verifiedVariants[0]!.nodeId;
    const renamed=r.workspace.nodes.map(n=>n.id===id?{...n,name:"renamed.mp4"}:n);
    const second=await stageCanonicalFullIDEImages({scope,previous:first.revision,baseVersion:5,nodes:renamed,upload,journal});
    expect(second.revision.bindings[0]?.path).toBe("public/videos/renamed.mp4");expect(second.revision.bindings[0]?.objectKey).toBe(first.revision.bindings[0]?.objectKey);
    const third=await stageCanonicalFullIDEImages({scope,previous:second.revision,baseVersion:6,nodes:renamed.filter(n=>n.id!==id),upload,journal});
    expect(third.revision.bindings).toEqual([]);expect(first.revision.bindings).toHaveLength(1);expect(upload).not.toHaveBeenCalled();
  });
  it("rejects mutated video bytes before an upload or commit",async()=>{
    const r=fixture().make(),upload=noUpload(),journal=noUpload(),id=r.verifiedVariants[0]!.nodeId;
    const nodes=r.workspace.nodes.map(n=>n.id===id&&n.kind==="file"&&n.binary?{...n,binary:{...n.binary,data:Buffer.alloc(n.binary.sizeBytes).toString("base64")}}:n);
    await expect(stageCanonicalFullIDEImages({scope,previous:prior,baseVersion:4,nodes,verifiedVariants:r.verifiedVariants,upload,journal})).rejects.toThrow("MANAGED_BINARY_VARIANT_BYTES_MISMATCH");expect(upload).not.toHaveBeenCalled();
  });
  it("rejects changed retained MP4 bytes without a new verified catalog binding",async()=>{
    const r=fixture().make(),upload=noUpload(),journal=noUpload(),id=r.verifiedVariants[0]!.nodeId;
    const first=await stageCanonicalFullIDEImages({scope,previous:prior,baseVersion:4,nodes:r.workspace.nodes,verifiedVariants:r.verifiedVariants,upload,journal});
    const nodes=r.workspace.nodes.map(n=>n.id===id&&n.kind==="file"&&n.binary?{...n,binary:{...n.binary,data:Buffer.alloc(n.binary.sizeBytes).toString("base64")}}:n);
    await expect(stageCanonicalFullIDEImages({scope,previous:first.revision,baseVersion:5,nodes,upload,journal})).rejects.toThrow("MANAGED_BINARY_VARIANT_REPLACEMENT_UNVERIFIED");expect(upload).not.toHaveBeenCalled();
    await expect(stageCanonicalFullIDEImages({scope,previous:first.revision,baseVersion:5,nodes,allowNativeAvImports:true,upload,journal})).rejects.toThrow("MANAGED_BINARY_VARIANT_REPLACEMENT_UNVERIFIED");expect(upload).not.toHaveBeenCalled();
  });
  it("rejects foreign or repeated selections without a staging upload",async()=>{
    const r=fixture().make(),upload=noUpload(),journal=noUpload(),selection=r.verifiedVariants[0]!;
    for(const verifiedVariants of [[{...selection,asset:{...selection.asset,ownerId:"other_owner"}}],[selection,selection]]){
      await expect(stageCanonicalFullIDEImages({scope,previous:prior,baseVersion:4,nodes:r.workspace.nodes,verifiedVariants,upload,journal})).rejects.toThrow();
    }
    expect(upload).not.toHaveBeenCalled();
  });
  it("preserves the legacy unmanaged video behavior when no verified selection is provided",async()=>{
    const r=fixture().make(),upload=noUpload(),journal=noUpload();
    const result=await stageCanonicalFullIDEImages({scope,previous:prior,baseVersion:4,nodes:r.workspace.nodes,upload,journal});
    expect(result.revision.bindings).toEqual([]);expect(upload).not.toHaveBeenCalled();
  });
  it("blocks a missing reference, a noncanonical literal and conflicting native folder",()=>{
    const f=fixture();expect(()=>prepareManagedNativePlacement({scope,workspace:f.workspace,variants:[],timestamp:2})).toThrow("MANAGED_NATIVE_VARIANTS_INCOMPLETE");
    expect(()=>readNativePlacementReferences({...f.workspace,nodes:[{...f.workspace.nodes[0]!,kind:"file",content:"// __zoebuild_media/invalid"}]})).toThrow("MANAGED_NATIVE_REFERENCE_INVALID");
    const workspace={...f.workspace,nodes:f.workspace.nodes.map(n=>n.id==="node_public"?{...n,kind:"file" as const,content:"collision"}:n)};
    expect(()=>prepareManagedNativePlacement({scope,workspace,variants:[f.selected],timestamp:2})).toThrow("MANAGED_NATIVE_PATH_CONFLICT");
  });
  it("refuses over-budget source before base64 expansion",()=>{
    const f=fixture("video-mobile-v1",5*1024*1024);const workspace={...f.workspace,nodes:[...f.workspace.nodes,{id:"node_other",kind:"file" as const,name:"large.png",parentId:null,content:"",createdAt:1,updatedAt:1,binary:{encoding:"base64" as const,data:"",sizeBytes:ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes,mimeType:"image/png"}}]};
    expect(()=>prepareManagedNativePlacement({scope,workspace,variants:[f.selected],timestamp:2})).toThrow("MANAGED_NATIVE_WORKSPACE_LIMIT");
  });
});

describe("recurring canonical catalog placement",()=>{
  it("reuses an exact native node without duplicating its binary or uploading again",async()=>{
    const f=fixture("image-card-v1"),first=f.make(),upload=noUpload(),journal=noUpload();
    const v5=await stageCanonicalFullIDEImages({scope,previous:prior,baseVersion:4,nodes:first.workspace.nodes,verifiedVariants:first.verifiedVariants,upload,journal});
    const workspace={...first.workspace,nodes:first.workspace.nodes.map(n=>n.id==="node_entry"&&n.kind==="file"?{...n,content:f.workspace.nodes[0]!.kind==="file"?f.workspace.nodes[0]!.content:""}:n)};
    const second=prepareManagedNativePlacement({scope,workspace,variants:[f.selected],timestamp:3});
    expect(second.workspace.nodes.filter(n=>n.kind==="file"&&n.binary)).toHaveLength(1);
    expect(second.verifiedVariants).toEqual(first.verifiedVariants);
    const v6=await stageCanonicalFullIDEImages({scope,previous:v5.revision,baseVersion:5,nodes:second.workspace.nodes,verifiedVariants:second.verifiedVariants,upload,journal});
    expect(v6.revision.bindings).toEqual(v5.revision.bindings);expect(upload).not.toHaveBeenCalled();expect(journal).not.toHaveBeenCalled();
  });
  it("adds a second profile to an already managed head with both immutable pins",async()=>{
    const f=fixture("image-card-v1"),first=f.make(),g=fixture("image-hero-v1"),upload=noUpload(),journal=noUpload();
    const v5=await stageCanonicalFullIDEImages({scope,previous:prior,baseVersion:4,nodes:first.workspace.nodes,verifiedVariants:first.verifiedVariants,upload,journal});
    const workspace={...first.workspace,nodes:first.workspace.nodes.map(n=>n.id==="node_entry"&&n.kind==="file"?{...n,content:n.content+`\nconst hero=import.meta.env.BASE_URL+'${g.selected.reference.path}';`}:n)};
    const next=prepareManagedNativePlacement({scope,workspace,variants:[g.selected],timestamp:3});
    const v6=await stageCanonicalFullIDEImages({scope,previous:v5.revision,baseVersion:5,nodes:next.workspace.nodes,verifiedVariants:next.verifiedVariants,upload,journal});
    expect(v6.revision.bindings).toHaveLength(2);expect(v5.revision.bindings).toHaveLength(1);
    expect(readNativePlacementReferences(next.workspace)).toEqual([]);expect(hasUnpublishedZoeMediaReferences(next.workspace)).toBe(false);expect(upload).not.toHaveBeenCalled();
  });
  it("refuses a colliding modified native node even when its claimed checksum is unchanged",()=>{
    const f=fixture("image-card-v1"),first=f.make(),id=first.verifiedVariants[0]!.nodeId;
    const workspace={...first.workspace,nodes:first.workspace.nodes.map(n=>n.id==="node_entry"&&n.kind==="file"?{...n,content:`const src='${f.selected.reference.path}';`}:n.id===id&&n.kind==="file"&&n.binary?{...n,binary:{...n.binary,data:Buffer.alloc(n.binary.sizeBytes).toString("base64")}}:n)};
    expect(()=>prepareManagedNativePlacement({scope,workspace,variants:[f.selected],timestamp:3})).toThrow("MANAGED_NATIVE_PATH_CONFLICT");
  });
});


it("hydrates exactly the approved edits after the canonical native conversion and rejects altered bytes",async()=>{
  const f=fixture("image-card-v1"),candidate=f.make();
  const old=f.workspace.nodes.find(n=>n.kind==="file");const saved=candidate.workspace.nodes.find(n=>n.id==="node_entry");
  if(old?.kind!=="file"||saved?.kind!=="file")throw Error("fixture");
  const edits=[{path:"index.tsx",content:old.content}];
  expect(await verifyAppliedZoeNativeMediaEdits(candidate.workspace,edits)).toEqual([{path:"index.tsx",content:saved.content}]);
  expect(edits[0]?.content).toBe(old.content);
  const nodes=candidate.workspace.nodes.map(n=>n.kind==="file"&&n.binary?{...n,binary:{...n.binary,data:Buffer.alloc(n.binary.sizeBytes).toString("base64")}}:n);
  await expect(verifyAppliedZoeNativeMediaEdits({...candidate.workspace,nodes},edits)).rejects.toThrow("MEDIA_PLACEMENT_SAVED_ASSET_MISMATCH");
});

it("converts root-relative native image and video references and verifies saved bytes",async()=>{
 for(const profile of ["image-card-v1","video-mobile-v1"]){
  const f=fixture(profile);const text=`const media=publicAssetUrl("/${f.selected.reference.path}");`;
  const workspace={...f.workspace,nodes:f.workspace.nodes.map(n=>n.id==="node_entry"&&n.kind==="file"?{...n,content:text}:n)};
  const result=prepareManagedNativePlacement({scope,workspace,variants:[f.selected],timestamp:2});
  const edits=await verifyAppliedZoeNativeMediaEdits(result.workspace,[{content:text}]);
  const saved=result.workspace.nodes.find(n=>n.id==="node_entry");
  if(saved?.kind!=="file")throw Error("Expected saved entry");
  expect(edits[0]!.content).toBe(saved.content);
  expect(edits[0]!.content).toContain('publicAssetUrl("/');
 }
});
