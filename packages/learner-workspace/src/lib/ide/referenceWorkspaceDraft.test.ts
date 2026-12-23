import {describe,expect,it} from "vitest";
import type {FileNode,FSNode} from "@zoeskoul/learner-workspace/ide/types";
import {getIdeProductWorkspaceConfig} from "./ideProductConfig";
import {retainedWorkspaceDraftReferences,estimateWorkspaceUsage,validateWorkspaceDraftNodes,validateWorkspaceNodes} from "./workspacePolicy";
import {workspaceFileBinaryMetadata,workspaceFileToSyncEntry} from "./workspaceFileContent";
import {onChangeCode,commitInlineEdit,moveNode} from "@zoeskoul/learner-workspace/ide/workspaceHook/workspace.fileActions";
const policy=getIdeProductWorkspaceConfig("zoebuild").multiFile;
const hero:FileNode={id:"hero",kind:"file",name:"hero.png",content:"",parentId:null,createdAt:1,updatedAt:1};
const main:FileNode={...hero,id:"main",name:"index.html",content:"hello"};
const folder:FSNode={id:"folder",kind:"folder",name:"media",parentId:null,createdAt:1,updatedAt:1};
const ref={sizeBytes:100,mimeType:"image/png",checksum:`sha256:${"a".repeat(64)}`};
const refs=new Map([[hero.id,ref]]);
const access={hasUser:true,canUseMultiFile:true,canSaveCloud:false,canCreateProjects:false};
function draft(initial:FSNode[]){
 let nodes=initial;let toast:unknown;
 return {get nodes(){return nodes;},get toast(){return toast;},setNodes:(value:FSNode[]|((previous:FSNode[])=>FSNode[]))=>{nodes=typeof value==="function"?value(nodes):value;},setToast:(value:unknown)=>{toast=value;},setOpenTabs:()=>{},setActiveFileId:()=>{},setExpanded:()=>{},setInlineEdit:()=>{}};
}
describe("shared reference editor file actions",()=>{
 it("charges real bytes and excludes deleted or explicitly replaced references",()=>{
  expect(estimateWorkspaceUsage([hero,main],refs).totalBytes).toBe(105);
  expect(validateWorkspaceDraftNodes([hero,main],policy,refs)).toBeNull();
  expect(validateWorkspaceNodes([hero,main],policy)).not.toBeNull();
  expect(validateWorkspaceDraftNodes([hero,main],{...policy,maxWorkspaceBytes:104},refs)).not.toBeNull();
  expect(retainedWorkspaceDraftReferences([main],refs)?.size).toBe(0);
  const replacement:FileNode={...hero,binary:{encoding:"base64",data:"AQID",mimeType:"image/png",sizeBytes:3}};
  expect(retainedWorkspaceDraftReferences([replacement,main],refs)?.size).toBe(0);
  expect(workspaceFileBinaryMetadata(replacement,refs)).toEqual(replacement.binary);
 });
 it("rejects stale text callbacks against a retained or inline binary node",()=>{
  const d=draft([hero,main]);
  onChangeCode({activeFile:hero,code:"corrupted",references:refs,setNodes:d.setNodes});
  onChangeCode({activeFile:{...hero,name:"old.txt",content:"old"},code:"corrupted",references:refs,setNodes:d.setNodes});
  expect(d.nodes[0]).toEqual(hero);
  onChangeCode({activeFile:main,code:"updated",references:refs,setNodes:d.setNodes});
  expect(d.nodes[1]).toMatchObject({content:"updated"});
  const inline=draft([{...hero,binary:{encoding:"base64",data:"AQID",sizeBytes:3,mimeType:"image/png"}}]);
  onChangeCode({activeFile:{...hero,name:"old.txt"},code:"corrupted",setNodes:inline.setNodes});
  expect(inline.nodes[0]).toHaveProperty("binary");expect(inline.nodes[0]).toMatchObject({content:""});
 });
 it("renames or moves a reference without manufacturing bytes and rejects MIME mismatch",()=>{
  const d=draft([hero,main,folder]);
  const rename=(value:string)=>commitInlineEdit({access,policy,references:refs,inlineEdit:{mode:"rename",parentId:null,targetId:"hero",value},language:"web",nodes:d.nodes,activeFileId:"main",setNodes:d.setNodes,setExpanded:d.setExpanded,setInlineEdit:d.setInlineEdit,setActiveFileId:d.setActiveFileId,setOpenTabs:d.setOpenTabs,setToast:d.setToast});
  rename("cover.jpg");expect(d.nodes[0]).toEqual(hero);
  rename("cover.png");expect(d.nodes[0]).toMatchObject({name:"cover.png",content:""});expect(d.nodes[0]).not.toHaveProperty("binary");
  moveNode({policy,references:refs,nodes:d.nodes,id:"hero",parentId:"folder",setNodes:d.setNodes,setExpanded:d.setExpanded,setToast:d.setToast});
  expect(d.nodes[0]).toMatchObject({parentId:"folder"});
 });
 it("keeps reference metadata in the viewer and refuses byte-oriented export",()=>{
  expect(workspaceFileBinaryMetadata(hero,refs)).toEqual(ref);
  expect(()=>workspaceFileToSyncEntry({path:"hero.png",file:hero})).toThrow("Binary file bytes unavailable");
  expect(workspaceFileToSyncEntry({path:"index.html",file:main})).toEqual({kind:"file",path:"index.html",content:"hello"});
 });
});
