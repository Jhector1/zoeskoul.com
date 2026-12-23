import {createHash} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {resolveManagedRetainedWorkspace,reuseVerifiedRetainedBinaryBase} from "./resolveRetainedBinarySource";
import {encodeRetainedBinarySource,parseRetainedBinarySourceEnvelope} from "./retainedBinarySourceTransport";
import {stripVerifiedManagedBinaryWorkspace,hydrateVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {prepareAndCommitManagedBinaryRevision,type ManagedBinaryAtomicCommit} from "./managedBinaryCommit";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import type {ManagedBinaryRevision,ServerVerifiedBinaryAsset} from "./managedBinaryRevision";
vi.mock("server-only",()=>({}));
vi.mock("./prismaManagedBinaryPort",()=>({createPrismaManagedBinaryPort:()=>{throw Error("unexpected database read");}}));
const scope={ownerId:"owner_test_1234",buildProjectId:"project_test_1234"};
const bytes=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
const sha256=createHash("sha256").update(bytes).digest("hex");
const assetId="asset_test_123456";
const asset:ServerVerifiedBinaryAsset={...scope,assetId,sha256,byteLength:bytes.length,mimeType:"image/png",objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`};
const reference={nodeId:"hero_node",mimeType:asset.mimeType,sizeBytes:asset.byteLength,checksum:`sha256:${sha256}`};
const revision:ManagedBinaryRevision={...scope,sourceVersion:3,bindings:[{...asset,nodeId:reference.nodeId,path:"public/hero.png"}]};
const file=(id:string,name:string,content:string,parentId:string|null=null)=>({id,name,kind:"file" as const,parentId,content,createdAt:1,updatedAt:1});
const base:WorkspaceStateV2={version:2,language:"web",leftPct:30,entryFileId:"entry",activeFileId:"entry",openTabs:["entry"],expanded:["public"],stdin:"",nodes:[file("entry","index.tsx","export const value=1"),{id:"public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1},{...file(reference.nodeId,"hero.png","","public"),binary:{encoding:"base64",data:bytes.toString("base64"),mimeType:asset.mimeType,sizeBytes:bytes.length,checksum:reference.checksum}}]};
async function fixture(){
 const snapshot=await stripVerifiedManagedBinaryWorkspace({scope,sourceVersion:3,revision,workspace:base});
 const record={kind:"managed" as const,revision,snapshot};
 const next={...base,nodes:base.nodes.map(n=>n.id===reference.nodeId?{...n,name:"renamed.png"}:n.id==="entry"?{...n,content:"export const value=2"}:n)};
 const wire=encodeRetainedBinarySource(next,base);
 const envelope=parseRetainedBinarySourceEnvelope({...wire})!;
 const uploads=vi.fn(async()=>asset),journal=vi.fn(async()=>{});
 const commits:ManagedBinaryAtomicCommit<WorkspaceStateV2>[]=[];
 const port={readOwnedRevision:async()=>record,commitOwnedRevision:async(commit:ManagedBinaryAtomicCommit<WorkspaceStateV2>)=>{commits.push(commit);return {kind:"committed" as const,sourceVersion:commit.sourceVersion};}};
 const commit=(workspace:WorkspaceStateV2,retainedReferences= new Map([[reference.nodeId,reference]]))=>prepareAndCommitManagedBinaryRevision({scope,baseVersion:3,previous:revision,workspace,retainedReferences,upload:uploads,journal,port});
 return {record,next,envelope,uploads,journal,commits,commit};
}
describe("exact retained managed source commits",()=>{
 it("resolves and commits an edit and rename without original bytes, preserving the immutable object",async()=>{
  const f=await fixture();const resolved=resolveManagedRetainedWorkspace(f.envelope,f.record,scope,3);
  expect(resolved.workspace.nodes[2]).not.toHaveProperty("binary");
  expect(reuseVerifiedRetainedBinaryBase(resolved.verifiedBase,f.record,scope,3)).toEqual(f.record.snapshot.workspace);
  const result=await f.commit(resolved.workspace,new Map([[reference.nodeId,reference]]));
  expect(result).toEqual({sourceVersion:4,stagedAssets:0});expect(f.uploads).not.toHaveBeenCalled();expect(f.journal).not.toHaveBeenCalled();
  const committed=f.commits[0];expect(committed.revision.bindings[0]).toEqual({...revision.bindings[0],path:"public/renamed.png"});
  expect(committed.snapshot.workspace.nodes[2]).not.toHaveProperty("binary");
  expect(await hydrateVerifiedManagedBinaryWorkspace({scope,sourceVersion:4,revision:committed.revision,stored:committed.snapshot,readObject:async()=>bytes})).toEqual(f.next);
 });
 it("rejects forged descriptors and mismatched owner/version before staging",async()=>{
  const f=await fixture();
  expect(()=>resolveManagedRetainedWorkspace({...f.envelope,references:[{...reference,checksum:`sha256:${"0".repeat(64)}`}]},f.record,scope,3)).toThrow();
  expect(()=>resolveManagedRetainedWorkspace(f.envelope,f.record,{...scope,ownerId:"other_owner"},3)).toThrow();
  expect(()=>resolveManagedRetainedWorkspace(f.envelope,f.record,scope,4)).toThrow();
  expect(f.uploads).not.toHaveBeenCalled();
 });
 it("rejects stale proof and requires references outside the reference-aware save path",async()=>{
  const f=await fixture();const resolved=resolveManagedRetainedWorkspace(f.envelope,f.record,scope,3);
  expect(()=>reuseVerifiedRetainedBinaryBase(resolved.verifiedBase,{...f.record,revision:{...revision,sourceVersion:4}},scope,3)).toThrow();
  expect(()=>parseBuildWorkspaceMutation(resolved.workspace)).toThrow();
 });
 it("rejects missing, ambiguous or wrong-path retained nodes before staging",async()=>{
  const f=await fixture();const resolved=resolveManagedRetainedWorkspace(f.envelope,f.record,scope,3);
  await expect(f.commit({...resolved.workspace,nodes:resolved.workspace.nodes.filter(n=>n.id!==reference.nodeId)})).rejects.toThrow();
  await expect(f.commit(f.next)).rejects.toThrow();
  await expect(f.commit({...resolved.workspace,nodes:resolved.workspace.nodes.map(n=>n.id===reference.nodeId?{...n,name:"hero.jpg"}:n)})).rejects.toThrow();
  expect(f.uploads).not.toHaveBeenCalled();expect(f.commits).toHaveLength(0);
 });
 it("supports a retained image alongside new inline bytes in the same atomic revision",async()=>{
  const f=await fixture();const resolved=resolveManagedRetainedWorkspace(f.envelope,f.record,scope,3);
  const old=base.nodes[2];if(old.kind!=="file")throw Error("fixture");
  const otherBytes=Buffer.from(bytes);otherBytes[otherBytes.length-1]=2;
  const digest=createHash("sha256").update(otherBytes).digest("hex");
  const otherAssetId="asset_other_123456";
  f.uploads.mockImplementation(async()=>({...asset,assetId:otherAssetId,sha256:digest,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${otherAssetId}/${digest}`}));
  await f.commit({...resolved.workspace,nodes:[...resolved.workspace.nodes,{...old,id:"second_node",name:"second.png",binary:{encoding:"base64",mimeType:asset.mimeType,data:otherBytes.toString("base64"),sizeBytes:otherBytes.length,checksum:`sha256:${digest}`}}]});
  expect(f.uploads).toHaveBeenCalledTimes(1);expect(f.journal).toHaveBeenCalledTimes(1);expect(f.commits[0].revision.bindings).toHaveLength(2);
 });
 it("preserves deletion semantics and refuses unproven references",async()=>{
  const f=await fixture();const workspace={...base,nodes:base.nodes.filter(n=>n.id!==reference.nodeId)};
  await f.commit(workspace,new Map());expect(f.commits[0].revision.bindings).toEqual([]);expect(revision.bindings).toHaveLength(1);
  await expect(f.commit(workspace,new Map([["unknown",reference]]))).rejects.toThrow();
  expect(f.uploads).not.toHaveBeenCalled();
 });
});

describe("shared reference-only editor projection and draft transport",()=>{
 it("projects and re-saves code/rename without binary hydration or storage locators",async()=>{
  const {projectEditorReferenceWorkspace}=await import("./projectEditorReferenceWorkspace");
  const {encodeEditorReferenceDraft}=await import("./editorReferenceWorkspace");
  const f=await fixture();const editor=projectEditorReferenceWorkspace({scope,sourceVersion:3,record:f.record});
  expect(editor.references).toEqual([{...reference,path:"public/hero.png"}]);
  expect(JSON.stringify(editor)).not.toContain(asset.objectKey);
  expect(JSON.stringify(editor)).not.toContain(bytes.toString("base64"));
  const draft={...editor.workspace,nodes:editor.workspace.nodes.map(n=>n.id===reference.nodeId?{...n,name:"renamed.png"}:n.id==="entry"?{...n,content:"export const value=2"}:n)};
  const wire=encodeEditorReferenceDraft(editor,draft);
  expect(wire.retainedBinaries).toEqual([reference]);
  const resolved=resolveManagedRetainedWorkspace(parseRetainedBinarySourceEnvelope(wire)!,f.record,scope,3);
  expect(resolved.workspace).toEqual(draft);
  await f.commit(resolved.workspace);expect(f.uploads).not.toHaveBeenCalled();
 });
 it("rejects invalid reference envelopes and binary-to-text changes before saving",async()=>{
  const {projectEditorReferenceWorkspace}=await import("./projectEditorReferenceWorkspace");
  const {encodeEditorReferenceDraft,assertEditorReferenceWorkspace}=await import("./editorReferenceWorkspace");
  const f=await fixture();const editor=projectEditorReferenceWorkspace({scope,sourceVersion:3,record:f.record});
  expect(()=>assertEditorReferenceWorkspace({...editor,references:[]})).toThrow();
  expect(()=>assertEditorReferenceWorkspace({...editor,references:[{...editor.references[0],path:"public/other.png"}]})).toThrow();
  expect(()=>assertEditorReferenceWorkspace({...editor,references:[...editor.references,...editor.references]})).toThrow();
  expect(()=>encodeEditorReferenceDraft(editor,{...editor.workspace,nodes:editor.workspace.nodes.map(n=>n.id===reference.nodeId?{...n,content:"<svg/>"}:n)})).toThrow();
  expect(()=>encodeEditorReferenceDraft(editor,{...editor.workspace,nodes:editor.workspace.nodes.map(n=>n.id===reference.nodeId?{...n,name:"hero.jpg"}:n)})).toThrow();
 });
 it("handles explicit deletion and new inline replacement without inventing references",async()=>{
  const {projectEditorReferenceWorkspace}=await import("./projectEditorReferenceWorkspace");
  const {encodeEditorReferenceDraft}=await import("./editorReferenceWorkspace");
  const f=await fixture();const editor=projectEditorReferenceWorkspace({scope,sourceVersion:3,record:f.record});
  const deleted={...editor.workspace,nodes:editor.workspace.nodes.filter(n=>n.id!==reference.nodeId)};
  expect(encodeEditorReferenceDraft(editor,deleted)).toEqual({workspace:deleted});
  expect(encodeEditorReferenceDraft(editor,base)).toEqual({workspace:base});
 });
});
