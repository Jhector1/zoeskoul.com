import {describe,expect,it,vi} from "vitest";
import type {WorkspaceStateV2,FileNode} from "@zoeskoul/learner-workspace/ide/types";
import {EDITOR_REFERENCE_WORKSPACE_FORMAT,assertEditorReferenceWorkspace,encodeEditorReferenceDraft,acknowledgeEditorReferenceDraft,type EditorReferenceWorkspace} from "./editorReferenceWorkspace";
import {hasUnsavedZoeWorkspaceSource} from "./zoeWorkspaceSourceDirty";
import {mutateApplicationAssets} from "./applicationAssetMutation";
import {savedSourceMediaUrls,sourceMediaUrls} from "./sourceMediaDelivery";
import {sameSubmittedReferenceSource} from "./reconcileSubmittedSource";
import {fetchAuthoritativeReferenceShellProject} from "./fetchAuthoritativeAppliedProject";
import {verifyAppliedZoeSource} from "./verifyAppliedZoeSource";
import {exportWorkspaceEntries} from "@zoeskoul/learner-workspace/ide/fsTree";
const digest=`sha256:${"a".repeat(64)}`;
const file=(id:string,name:string,content:string,parentId:string|null=null):FileNode=>({id,kind:"file",name,content,parentId,createdAt:1,updatedAt:1});
const workspace:WorkspaceStateV2={version:2,language:"web",nodes:[file("main","index.html","hello"),{id:"public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1},{id:"images",kind:"folder",name:"images",parentId:"public",createdAt:1,updatedAt:1},file("hero","hero.png","","public")],entryFileId:"main",activeFileId:"hero",openTabs:["main","hero"],expanded:["public"],stdin:"",leftPct:30};
const ref={nodeId:"hero",path:"public/hero.png",sizeBytes:300,mimeType:"image/png",checksum:digest};
const base:EditorReferenceWorkspace={format:EDITOR_REFERENCE_WORKSPACE_FORMAT,sourceVersion:3,workspace,references:[ref]};
const references=new Map([[ref.nodeId,ref]]);
const selection=[{nodeId:"hero",path:ref.path}];
describe("reference editor browser/host cutover",()=>{
 it("opens a byte-free projection, retains its descriptor on code edit, and rejects generic byte export",()=>{
  assertEditorReferenceWorkspace(base);
  const draft={...workspace,nodes:workspace.nodes.map(node=>node.id==="main"?{...node,content:"new"}:node)};
  expect(hasUnsavedZoeWorkspaceSource(workspace,draft,references)).toBe(true);
  expect(hasUnsavedZoeWorkspaceSource(workspace,{...workspace,activeFileId:"main"},references)).toBe(false);
  const wire=encodeEditorReferenceDraft(base,draft);
  expect(wire.retainedBinaries).toEqual([{nodeId:"hero",sizeBytes:300,mimeType:"image/png",checksum:digest}]);
  expect(wire.workspace.nodes[3]).not.toHaveProperty("binary");
  expect(()=>exportWorkspaceEntries(workspace.nodes)).toThrow("Binary file bytes unavailable");
 });
 it("uses the same Manage mutation/save path for move, rename, delete and acknowledgement",()=>{
  const moved=mutateApplicationAssets(workspace,{action:"move",files:selection,folder:{nodeId:"images",path:"public/images"}},2,()=>"new",references);
  expect(hasUnsavedZoeWorkspaceSource(workspace,moved,references)).toBe(true);
  const acknowledged=acknowledgeEditorReferenceDraft(base,moved,4);
  expect(acknowledged.references).toEqual([{...ref,path:"public/images/hero.png"}]);
  const movedRefs=new Map(acknowledged.references.map(item=>[item.nodeId,item]));
  const renamed=mutateApplicationAssets(moved,{action:"rename",files:[{nodeId:"hero",path:"public/images/hero.png"}],name:"cover.png"},3,()=>"new",movedRefs);
  expect(acknowledgeEditorReferenceDraft(acknowledged,renamed,5).references[0]?.path).toBe("public/images/cover.png");
  const deleted=mutateApplicationAssets(moved,{action:"delete",files:[{nodeId:"hero",path:"public/images/hero.png"}]},3,()=>"new",movedRefs);
  const afterDelete=acknowledgeEditorReferenceDraft(acknowledged,deleted,5);
  expect(afterDelete.references).toEqual([]);
  expect(afterDelete.workspace.activeFileId).toBe("main");
  expect(()=>encodeEditorReferenceDraft(afterDelete,moved)).toThrow();
 });
 it("rejects a different extension and a changed node kind",()=>{
  expect(()=>mutateApplicationAssets(workspace,{action:"rename",files:selection,name:"hero.jpg"},2,()=>"new",references)).toThrow();
  expect(()=>encodeEditorReferenceDraft(base,{...workspace,nodes:workspace.nodes.map(node=>node.id==="hero"?{id:node.id,kind:"folder",name:"hero",parentId:node.parentId,createdAt:1,updatedAt:1}:node)})).toThrow();
 });
 it("resolves saved media using its exact revision and node even after an unsaved move",()=>{
  const node=workspace.nodes[3] as FileNode;
  expect(savedSourceMediaUrls("project",3,{...node,parentId:"images"},workspace,references)).toEqual(sourceMediaUrls("project",3,"hero"));
  expect(savedSourceMediaUrls("project",3,{...node,name:"hero.jpg"},workspace,references)).toBeUndefined();
  expect(savedSourceMediaUrls("project",3,{...node,id:"other"},workspace,references)).toBeUndefined();
 });
 it("confirms an uncertain save from submitted retained descriptors without reading bytes",async()=>{
  const payload=encodeEditorReferenceDraft(base,workspace);
  expect(await sameSubmittedReferenceSource(workspace,{...base,sourceVersion:4},payload.retainedBinaries)).toBe(true);
  expect(await sameSubmittedReferenceSource(workspace,{...base,sourceVersion:4},[])).toBe(false);
  expect(await sameSubmittedReferenceSource(workspace,{...base,sourceVersion:4},[{...payload.retainedBinaries![0]!,checksum:`sha256:${"b".repeat(64)}`}])).toBe(false);
 });
 it("fetches the explicit reference projection, not a hydrated workspace",async()=>{
  const metadata={buildProjectId:"project",codeProjectId:"code",title:"Test",status:"draft",description:null,sourceVersion:3,language:"web",stackId:"tanstack-start-v1"};
  const fetchImpl=vi.fn(async()=>new Response(JSON.stringify({ok:true,project:metadata,editor:base})));
  const project=await fetchAuthoritativeReferenceShellProject({buildProjectId:"project",fetchImpl});
  expect(project.workspace).toEqual(workspace);expect(project.editorReferences).toEqual([ref]);
  expect(fetchImpl).toHaveBeenCalledOnce();
  await expect(fetchAuthoritativeReferenceShellProject({buildProjectId:"project",fetchImpl:vi.fn(async()=>new Response(JSON.stringify({ok:true,project:{...metadata,sourceVersion:4},editor:base})))})).rejects.toThrow();
 });
 it("never treats stripped binary references as valid empty AI text edits",()=>{
  const proposal = (path:string,content:string): Parameters<typeof verifyAppliedZoeSource>[1] => [{
   path,content,beforeSha256:"0".repeat(64),beforePreview:"",afterPreview:content,
  }];
  expect(()=>verifyAppliedZoeSource(workspace,proposal("public/hero.png",""))).toThrow("APPLIED_EDIT_SNAPSHOT_MISMATCH");
  expect(verifyAppliedZoeSource(workspace,proposal("index.html","hello"))).toEqual(["index.html"]);
 });
});

it("retains media when replacing a text file and rejects replacing the referenced image as text",async()=>{
 const {replaceSelectedApplicationTextFile}=await import("./buildWorkspaceMutation");
 const bytes=new TextEncoder().encode("Updated title");
 const draft=replaceSelectedApplicationTextFile({...workspace,activeFileId:"main"},"main",bytes,10,references);
 expect(encodeEditorReferenceDraft(base,draft).retainedBinaries?.[0]?.nodeId).toBe("hero");
 expect(()=>replaceSelectedApplicationTextFile(workspace,"hero",bytes,10,references)).toThrow();
});
