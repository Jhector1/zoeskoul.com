import {createHash} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {prepareManagedNativePlacement,prepareManagedNativeImageReplacement,readNativePlacementReferences} from "./managedBinaryNativePlacement";
import {prepareAndCommitManagedBinaryRevision,loadHydratedManagedBinaryRevision,type ManagedBinaryAtomicCommit,type ManagedBinaryAtomicSourcePort} from "./managedBinaryCommit";
import {replaceApplicationBinaryNodes} from "./projectApplicationBinary";
import {copyPrivatePngIntoApplication} from "../../components/builder/projectMediaApplicationImport";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const oldId=`asset_${"a".repeat(32)}`,newId=`asset_${"b".repeat(32)}`;
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
function variant(assetId:string,profileId:string,marker:number,sourceSha256:string){
 const bytes=new Uint8Array(32);bytes.set([82,73,70,70,0,0,0,0,87,69,66,80]);bytes[20]=marker;
 const sha256=hash(bytes),identity=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sourceSha256}/${profileId}`;
 return {bytes,variant:{...scope,identity,sourceAssetId:assetId,sourceSha256,profileId,objectKey:`${identity}/${sha256}`,sha256,mimeType:"image/webp",byteLength:bytes.length}};
}
async function fixture(){
 const original=[variant(oldId,"image-card-v1",1,"c".repeat(64)),variant(oldId,"image-hero-v1",2,"c".repeat(64))];
 const replacement=[variant(newId,"image-card-v1",3,"d".repeat(64)),variant(newId,"image-hero-v1",4,"d".repeat(64))];
 const paths=original.map(v=>`__zoebuild_media/v1/${oldId}/${v.variant.profileId}/${v.variant.sha256}.webp`);
 const workspace:WorkspaceStateV2={version:2,language:"web",stdin:"",leftPct:30,expanded:[],openTabs:["node_entry"],entryFileId:"node_entry",activeFileId:"node_entry",nodes:[{id:"node_entry",kind:"file",name:"index.tsx",parentId:null,content:paths.map((p,i)=>`const image${i} = '${p}';`).join("\n"),createdAt:1,updatedAt:1}]};
 const refs=readNativePlacementReferences(workspace);
 const placed=prepareManagedNativePlacement({scope,workspace,variants:original.map((v,i)=>({...v,reference:refs[i]!})),timestamp:2});
 const upload=vi.fn(async()=>{throw Error("UNEXPECTED_UPLOAD");}),journal=vi.fn(async()=>{throw Error("UNEXPECTED_JOURNAL");});
 const records:ManagedBinaryAtomicCommit<WorkspaceStateV2>[]=[];
 const port:ManagedBinaryAtomicSourcePort<WorkspaceStateV2>={async commitOwnedRevision(value){records.push(value);return {kind:"committed",sourceVersion:value.sourceVersion};},async readOwnedRevision({sourceVersion}){const row=records.find(r=>r.sourceVersion===sourceVersion);return row?{kind:"managed",snapshot:row.snapshot,revision:row.revision}:null;}};
 await prepareAndCommitManagedBinaryRevision({scope,baseVersion:4,previous:{...scope,sourceVersion:4,bindings:[]},...placed,upload,journal,port});
 const previous=records[0]!.revision;
 const request={scope,previous,baseVersion:5,workspace:placed.workspace,sourceAssetId:oldId,replacementAssetId:newId,variants:replacement,timestamp:3};
 return {original,replacement,previous,request,placed,upload,journal,port,records};
}
describe("shared exact-provenance image replacement candidate",()=>{
 it("replaces every profile at the same path and node, commits through the existing writer and hydrates both versions",async()=>{
  const f=await fixture(),before=structuredClone(f.placed.workspace),manifest=structuredClone(f.previous);
  const candidate=prepareManagedNativeImageReplacement(f.request);
  expect(candidate.workspace.nodes.map(n=>[n.id,n.name,n.parentId])).toEqual(before.nodes.map(n=>[n.id,n.name,n.parentId]));
  expect(candidate.workspace.nodes.filter(n=>n.kind==="file"&&!n.binary)).toEqual(before.nodes.filter(n=>n.kind==="file"&&!n.binary));
  expect(candidate.workspace.activeFileId).toBe(before.activeFileId);
  expect(candidate.verifiedVariants).toHaveLength(2);
  expect(await prepareAndCommitManagedBinaryRevision({scope,baseVersion:5,previous:f.previous,...candidate,upload:f.upload,journal:f.journal,port:f.port})).toEqual({sourceVersion:6,stagedAssets:0});
  const newer=f.records[1]!.revision;
  expect(newer.bindings.map(b=>[b.nodeId,b.path])).toEqual(f.previous.bindings.map(b=>[b.nodeId,b.path]));
  expect(newer.bindings.every(b=>b.variant?.sourceAssetId===newId)).toBe(true);
  expect(f.previous).toEqual(manifest);expect(f.placed.workspace).toEqual(before);
  const all=[...f.original,...f.replacement];
  const readObject=async(key:string)=>all.find(v=>v.variant.objectKey===key)?.bytes??null;
  expect(await loadHydratedManagedBinaryRevision({scope,sourceVersion:5,port:f.port,readObject})).toEqual(before);
  expect(await loadHydratedManagedBinaryRevision({scope,sourceVersion:6,port:f.port,readObject})).toEqual(candidate.workspace);
  expect(f.upload).not.toHaveBeenCalled();expect(f.journal).not.toHaveBeenCalled();
 });
 it("rejects missing or repeated profile variants and foreign identities",async()=>{
  const f=await fixture();
  for(const variants of [f.replacement.slice(0,1),[f.replacement[0]!,f.replacement[0]!],[f.replacement[0]!,{...f.replacement[1]!,variant:{...f.replacement[1]!.variant,ownerId:"other_owner"}}],f.original])
   expect(()=>prepareManagedNativeImageReplacement({...f.request,variants})).toThrow();
  expect(f.records).toHaveLength(1);
 });
 it("rejects stale or unbound source identity rather than guessing by filename",async()=>{
  const f=await fixture();
  expect(()=>prepareManagedNativeImageReplacement({...f.request,baseVersion:6})).toThrow("MANAGED_BINARY_REVISION_MISMATCH");
  expect(()=>prepareManagedNativeImageReplacement({...f.request,sourceAssetId:`asset_${"f".repeat(32)}`})).toThrow("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
  expect(()=>prepareManagedNativeImageReplacement({...f.request,previous:{...f.previous,bindings:[]}})).toThrow("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 });
 it("rejects changed old or new bytes, missing nodes and changed paths without partial mutation",async()=>{
  const f=await fixture(),before=structuredClone(f.placed.workspace),id=f.previous.bindings[0]!.nodeId;
  const oldNode=f.placed.workspace.nodes.find(n=>n.id===id)!;
  if(oldNode.kind!=="file"||!oldNode.binary)throw Error("fixture");
  const oldBinary=oldNode.binary;
  for(const nodes of [f.placed.workspace.nodes.filter(n=>n.id!==id),f.placed.workspace.nodes.map(n=>n.id===id?{...n,name:"other.webp"}:n),f.placed.workspace.nodes.map(n=>n.id===id?{...oldNode,binary:{...oldBinary,data:Buffer.alloc(oldBinary.sizeBytes).toString("base64")}}:n)])
   expect(()=>prepareManagedNativeImageReplacement({...f.request,workspace:{...f.placed.workspace,nodes}})).toThrow("MANAGED_REPLACEMENT_WORKSPACE_MISMATCH");
  expect(()=>prepareManagedNativeImageReplacement({...f.request,variants:[{...f.replacement[0]!,bytes:Buffer.alloc(32)},f.replacement[1]!]})).toThrow("MANAGED_BINARY_VARIANT_UNVERIFIED");
  expect(f.placed.workspace).toEqual(before);expect(f.records).toHaveLength(1);
 });
 it("rejects incompatible bytes and duplicate node replacements in the shared Code helper",async()=>{
  const f=await fixture(),binding=f.previous.bindings[0]!,node=f.placed.workspace.nodes.find(n=>n.id===binding.nodeId)!;
  if(node.kind!=="file"||!node.binary)throw Error("fixture");
  const change={nodeId:node.id,expectedPath:binding.path,expected:node.binary,next:node.binary};
  expect(()=>replaceApplicationBinaryNodes(f.placed.workspace,[change,change],3)).toThrow("APPLICATION_BINARY_REPLACEMENT_INVALID");
  expect(()=>replaceApplicationBinaryNodes(f.placed.workspace,[{...change,next:{...change.next,mimeType:"image/png"}}],3)).toThrow("APPLICATION_BINARY_REPLACEMENT_INVALID");
  expect(()=>replaceApplicationBinaryNodes(f.placed.workspace,[{...change,expectedPath:"public/other.webp"}],3)).toThrow("APPLICATION_BINARY_REPLACEMENT_INVALID");
 });
 it("keeps the existing Code PNG replacement and node identity working through the same helper",async()=>{
  const f=await fixture();
  const bytes=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=","base64");
  const asset={id:oldId,kind:"image" as const,origin:"uploaded" as const,mimeType:"image/png" as const,width:1,height:1,byteLength:bytes.length,altText:null,previewPath:"/private"};
  let index=0;const args={source:f.placed.workspace,asset,base64:bytes.toString("base64"),checksum:`sha256:${hash(bytes)}`,timestamp:3,newFolderId:()=>`folder_${++index}`};
  const imported=copyPrivatePngIntoApplication(args);
  const replaced=copyPrivatePngIntoApplication({...args,source:imported,asset:{...asset,id:newId},replaceSelected:true,timestamp:4});
  expect(replaced.nodes.map(n=>[n.id,n.name,n.parentId])).toEqual(imported.nodes.map(n=>[n.id,n.name,n.parentId]));
  expect(replaced.activeFileId).toBe(imported.activeFileId);
 });
});
