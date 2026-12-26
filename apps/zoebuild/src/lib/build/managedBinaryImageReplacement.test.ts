import {createHash} from "node:crypto";
import {websitePassiveAssetFixtures} from "./websitePassiveAssetFixtures.testdata";
import {describe,it,expect,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {prepareManagedNativePlacement,prepareManagedNativeImageReplacement,readNativePlacementReferences} from "./managedBinaryNativePlacement";
import {prepareAndCommitManagedBinaryRevision,loadHydratedManagedBinaryRevision,type ManagedBinaryAtomicCommit,type ManagedBinaryAtomicSourcePort} from "./managedBinaryCommit";
import {applicationBinaryPath,replaceApplicationBinaryNodes} from "./projectApplicationBinary";
import {copyPrivatePngIntoApplication} from "../../components/builder/projectMediaApplicationImport";
import {assertManagedImageReplacementDelta} from "./managedImageReplacementPromotion";
import {stripVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import type {ManagedBinaryRevision,ServerVerifiedBinaryAsset} from "./managedBinaryRevision";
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

// Reuse already verified library originals, not a second native upload. The
// in-memory port exercises the actual staging/hydration code; the DB authority
// and concurrent purge fence are independently tested by V14K.
function nativeFixture(mimeType="image/jpeg"){
 const video=mimeType==="video/mp4",audio=mimeType==="audio/mp4",webm=mimeType==="video/webm",font=mimeType==="font/woff2",pdf=mimeType==="application/pdf",ext=pdf?"pdf":video?"mp4":audio?"m4a":webm?"webm":font?"woff2":"jpg";
 // Signature-shaped synthetic bytes; actual catalog admission is independently verified.
 const oldBytes=pdf?Buffer.from("%PDF-1.7 old"):font?Buffer.from(websitePassiveAssetFixtures.woff2,"base64"):video||audio||webm?Buffer.from("0000ftypisomOLD"):Buffer.from([255,216,255,1,217]),newBytes=pdf?Buffer.from("%PDF-1.7 new"):font?Buffer.from(oldBytes):video||audio||webm?Buffer.from("0000ftypisomNEW"):Buffer.from([255,216,255,2,217]);
 if(font)newBytes.writeUInt16BE(2,26); // WOFF2 minor version, not compressed table data.
 const original=(assetId:string,bytes:Uint8Array):ServerVerifiedBinaryAsset=>({...scope,assetId,sha256:hash(bytes),objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${hash(bytes)}`,byteLength:bytes.length,mimeType});
 const old=original(oldId,oldBytes),next=original(newId,newBytes),unrelated=original(`asset_${"e".repeat(32)}`,oldBytes);
 const files=[{asset:old,id:"node_logo",name:`logo.${ext}`},{asset:old,id:"node_hero",name:`hero.${ext}`},{asset:unrelated,id:"node_other",name:`other.${ext}`}];
 const workspace:WorkspaceStateV2={version:2,language:"web",stdin:"",leftPct:30,expanded:[],openTabs:["node_entry"],entryFileId:"node_entry",activeFileId:"node_entry",nodes:[{id:"node_entry",kind:"file",name:"index.tsx",parentId:null,content:`const media="/logo.${ext}";`,createdAt:1,updatedAt:1},{id:"node_public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1},...files.map(f=>({id:f.id,kind:"file" as const,name:f.name,parentId:"node_public",content:"",createdAt:1,updatedAt:1,binary:{encoding:"base64" as const,mimeType:f.asset.mimeType,data:oldBytes.toString("base64"),sizeBytes:oldBytes.length,checksum:`sha256:${f.asset.sha256}`}}))]};
 const previous:ManagedBinaryRevision={...scope,sourceVersion:5,bindings:files.map(f=>({...f.asset,nodeId:f.id,path:`public/${f.name}`}))};
 const request={scope,previous,baseVersion:5,workspace,sourceAssetId:oldId,replacementAssetId:newId,variants:[],original:{asset:next,bytes:newBytes},timestamp:2};
 const meta=(asset:ServerVerifiedBinaryAsset)=>({id:asset.assetId,sha256:asset.sha256,mimeType:asset.mimeType,folderId:null,displayName:null,originalFileName:null,updatedAt:"2026-12-22T00:00:00.000Z"});
 const promotion={operationId:"12345678-1234-4234-8234-123456789abc",source:{...meta(old),native:true as const},replacement:meta(next)};
 return {request,previous,workspace,old,next,oldBytes,newBytes,unrelated,promotion};
}
describe("exact native original replacement through the existing source writer",()=>{
 for(const mime of ["image/jpeg","video/mp4","audio/mp4","video/webm","font/woff2","application/pdf"])it(`reuses a ${mime} library original for all linked nodes and hydrates old and new revisions`,async()=>{
  const f=nativeFixture(mime),candidate=prepareManagedNativeImageReplacement(f.request);
  const initial=await stripVerifiedManagedBinaryWorkspace({scope,revision:f.previous,sourceVersion:5,workspace:f.workspace});
  const records:ManagedBinaryAtomicCommit<WorkspaceStateV2>[]=[{scope,expectedBaseVersion:4,sourceVersion:5,revision:f.previous,snapshot:initial}];
  const port:ManagedBinaryAtomicSourcePort<WorkspaceStateV2>={async commitOwnedRevision(value){records.push(value);return {kind:"committed",sourceVersion:value.sourceVersion};},async readOwnedRevision({sourceVersion}){const row=records.find(r=>r.sourceVersion===sourceVersion);return row?{kind:"managed",snapshot:row.snapshot,revision:row.revision}:null;}};
  const upload=vi.fn(async()=>{throw Error("UNEXPECTED_UPLOAD");}),journal=vi.fn(async()=>{});
  const write={scope,baseVersion:5,previous:f.previous,...candidate,upload,journal,port};
  await expect(prepareAndCommitManagedBinaryRevision(write)).rejects.toThrow("MANAGED_BINARY_VARIANT_SELECTION_INVALID");
  expect(await prepareAndCommitManagedBinaryRevision({...write,allowVerifiedOriginals:true})).toEqual({sourceVersion:6,stagedAssets:0});
  const latest=records[1]!;
  expect(latest.revision.bindings.map(b=>[b.nodeId,b.path,b.assetId])).toEqual(f.previous.bindings.map(b=>[b.nodeId,b.path,b.assetId===oldId?newId:b.assetId]));
  assertManagedImageReplacementDelta({scope,baseVersion:5,previous:f.previous,next:latest.revision,before:initial.workspace,after:latest.snapshot.workspace,promotion:f.promotion});
  const readObject=async(key:string)=>key===f.next.objectKey?f.newBytes:key===f.old.objectKey||key===f.unrelated.objectKey?f.oldBytes:null;
  expect(await loadHydratedManagedBinaryRevision({scope,sourceVersion:5,port,readObject})).toEqual(f.workspace);
  expect(await loadHydratedManagedBinaryRevision({scope,sourceVersion:6,port,readObject})).toEqual(candidate.workspace);
  expect(upload).not.toHaveBeenCalled();expect(journal).not.toHaveBeenCalled();
  expect(candidate.workspace.nodes.find(n=>n.id==="node_other")).toEqual(f.workspace.nodes.find(n=>n.id==="node_other"));
  const partial={...latest.revision,bindings:latest.revision.bindings.map(b=>b.nodeId==="node_hero"?f.previous.bindings.find(p=>p.nodeId===b.nodeId)!:b)};
  expect(()=>assertManagedImageReplacementDelta({scope,baseVersion:5,previous:f.previous,next:partial,before:initial.workspace,after:latest.snapshot.workspace,promotion:f.promotion})).toThrow();
 });
 for(const mime of ["image/jpeg","video/mp4","audio/mp4","video/webm","font/woff2","application/pdf"])it(`rejects omitted, corrupt, wrong-ID and cross-project ${mime} selections`,()=>{
  const f=nativeFixture(mime);
  for(const original of [undefined,{asset:f.next,bytes:f.oldBytes},{asset:f.old,bytes:f.oldBytes},{asset:{...f.next,ownerId:"other_owner"},bytes:f.newBytes}])
   expect(()=>prepareManagedNativeImageReplacement({...f.request,original})).toThrow();
 });
 it("supports an original and its optimized profiles together, with one replacement identity",()=>{
  const f=nativeFixture(),oldVariant=variant(oldId,"image-card-v1",1,f.old.sha256),newVariant=variant(newId,"image-card-v1",2,f.next.sha256);
  const reference=`__zoebuild_media/v1/${oldId}/image-card-v1/${oldVariant.variant.sha256}.webp`;
  const work={...f.workspace,nodes:f.workspace.nodes.map(n=>n.kind==="file"&&n.id==="node_entry"?{...n,content:`const img='${reference}';`}:n)};
  const placed=prepareManagedNativePlacement({scope,workspace:work,variants:[{reference:readNativePlacementReferences(work)[0]!,...oldVariant}],timestamp:1});
  const managed=placed.verifiedVariants[0]!;
  const prior={...f.previous,bindings:[...f.previous.bindings,{...managed.asset,nodeId:managed.nodeId,path:applicationBinaryPath(placed.workspace,managed.nodeId)}]};
  const request={...f.request,previous:prior,workspace:placed.workspace,variants:[newVariant]};
  expect(prepareManagedNativeImageReplacement(request).verifiedVariants).toHaveLength(3);
  expect(()=>prepareManagedNativeImageReplacement({...request,variants:[variant(newId,"image-card-v1",2,"f".repeat(64))]})).toThrow();
 });
});

it("refuses a different-format original replacement for a native MP4",()=>{
 const video=nativeFixture("video/mp4"),image=nativeFixture();
 expect(()=>prepareManagedNativeImageReplacement({...video.request,original:image.request.original})).toThrow("MANAGED_REPLACEMENT_WORKSPACE_MISMATCH");
});

it("reuses cached verified MP4 and poster profiles together with the original, without changing paths",()=>{
 const f=nativeFixture("video/mp4");
 function videoVariant(asset:ServerVerifiedBinaryAsset,profileId:string,marker:number){
  const mimeType=profileId==="video-poster-v1"?"image/jpeg":"video/mp4",ext=mimeType==="image/jpeg"?"jpg":"mp4";
  const bytes=mimeType==="image/jpeg"?Buffer.from([255,216,255,marker,217]):Buffer.from(`0000ftypisom${marker}`);
  const sha256=hash(bytes),identity=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${asset.assetId}/${asset.sha256}/${profileId}`;
  return {bytes,ext,variant:{...scope,identity,sourceAssetId:asset.assetId,sourceSha256:asset.sha256,profileId,objectKey:`${identity}/${sha256}`,sha256,mimeType,byteLength:bytes.length}};
 }
 const profiles=["video-mobile-v1","video-poster-v1"],old=profiles.map(p=>videoVariant(f.old,p,1)),next=profiles.map(p=>videoVariant(f.next,p,2));
 const refs=old.map(v=>`__zoebuild_media/v1/${f.old.assetId}/${v.variant.profileId}/${v.variant.sha256}.${v.ext}`);
 const workspace={...f.workspace,nodes:f.workspace.nodes.map(n=>n.kind==="file"&&n.id==="node_entry"?{...n,content:refs.map(r=>`'${r}';`).join("\n")}:n)};
 const placed=prepareManagedNativePlacement({scope,workspace,variants:old.map((v,i)=>({...v,reference:readNativePlacementReferences(workspace)[i]!})),timestamp:1});
 const prior={...f.previous,bindings:[...f.previous.bindings,...placed.verifiedVariants.map(v=>({...v.asset,nodeId:v.nodeId,path:applicationBinaryPath(placed.workspace,v.nodeId)}))]};
 const request={...f.request,previous:prior,workspace:placed.workspace,variants:next};
 const result=prepareManagedNativeImageReplacement(request);
 expect(result.verifiedVariants).toHaveLength(4);
 expect(result.workspace.nodes.map(n=>[n.id,n.name,n.parentId])).toEqual(placed.workspace.nodes.map(n=>[n.id,n.name,n.parentId]));
 expect(()=>prepareManagedNativeImageReplacement({...request,variants:next.slice(0,1)})).toThrow("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
});
