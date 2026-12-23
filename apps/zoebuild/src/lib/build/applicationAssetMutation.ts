import {workspaceFileBinaryMetadata} from "@zoeskoul/learner-workspace/lib/ide/workspaceFileContent";
import {retainedWorkspaceDraftReferences,type WorkspaceBinaryReferences} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import type { WorkspaceStateV2, FSNode } from "@zoeskoul/learner-workspace/ide/types";
import { createWorkspacePathResolver } from "@zoeskoul/learner-workspace/ide/fsTree";
import { parseBuildWorkspaceMutation } from "./buildWorkspaceMutation";
import { isProjectAssetNameForMime, isProjectFolderName } from "./projectFileOrganizationContract";

export type ApplicationAssetSelection = Readonly<{nodeId:string;path:string}>;
export type ApplicationAssetFolder = Readonly<{nodeId:string;path:string}>;
export type ApplicationAssetMutation =
  | Readonly<{action:"move";files:readonly ApplicationAssetSelection[];folder:ApplicationAssetFolder}>
  | Readonly<{action:"delete";files:readonly ApplicationAssetSelection[]}>
  | Readonly<{action:"rename";files:readonly ApplicationAssetSelection[];name:string}>
  | Readonly<{action:"createFolder";folder:ApplicationAssetFolder;name:string}>;
export type ApplyApplicationAssetMutation = (baseVersion:number,command:ApplicationAssetMutation)=>Promise<boolean>;
const publicFolder=(path:string)=>path==="public"||path.startsWith("public/");

export function applicationAssetFolders(workspace:WorkspaceStateV2):ApplicationAssetFolder[]{
  const pathOf=createWorkspacePathResolver(workspace.nodes);
  return workspace.nodes.flatMap(node=>{
    if(node.kind!=="folder")return [];
    const path=pathOf(node.id);
    return publicFolder(path)?[{nodeId:node.id,path}]:[];
  }).sort((a,b)=>a.path.localeCompare(b.path));
}

/** Manage edits real source nodes, never private-library organization rows.
 * The result is a local draft, validated and persisted by the same source
 * save/CAS path as Code. Never mutate or delete an R2 object here. */
export function mutateApplicationAssets(workspace:WorkspaceStateV2,command:ApplicationAssetMutation,timestamp:number,newId:()=>string,references?:WorkspaceBinaryReferences):WorkspaceStateV2 {
  const byId=new Map(workspace.nodes.map(node=>[node.id,node]));
  const pathOf=createWorkspacePathResolver(workspace.nodes);
  const targetFolder=(folder:ApplicationAssetFolder)=>{
    const node=byId.get(folder.nodeId);
    if(node?.kind!=="folder"||pathOf(node.id)!==folder.path||!publicFolder(folder.path))throw Error("Application folder changed. Refresh the saved source.");
    return node;
  };
  let nodes:FSNode[];
  if(command.action==="createFolder"){
    const parent=targetFolder(command.folder);
    if(!isProjectFolderName(command.name))throw Error("Choose a valid folder name.");
    nodes=[...workspace.nodes,{kind:"folder",id:newId(),name:command.name,parentId:parent.id,createdAt:timestamp,updatedAt:timestamp}];
  }else{
    const selected=new Set<string>();
    for(const file of command.files){
      const node=byId.get(file.nodeId);
      if(selected.has(file.nodeId)||node?.kind!=="file"||!workspaceFileBinaryMetadata(node,references)||pathOf(node.id)!==file.path||!file.path.startsWith("public/"))throw Error("Application file selection changed. Refresh the saved source.");
      selected.add(file.nodeId);
    }
    if(!selected.size)throw Error("Select application assets first.");
    if(command.action==="delete")nodes=workspace.nodes.filter(node=>!selected.has(node.id));
    else if(command.action==="move"){
      const folder=targetFolder(command.folder);
      nodes=workspace.nodes.map(node=>selected.has(node.id)?{...node,parentId:folder.id,updatedAt:timestamp}:node);
    }else{
      if(selected.size!==1)throw Error("Select one file to rename.");
      const node=byId.get(command.files[0]!.nodeId);
      const binary=node?.kind==="file"?workspaceFileBinaryMetadata(node,references):undefined;
      if(!binary||!isProjectAssetNameForMime(command.name,binary.mimeType))throw Error("Keep the original file type when renaming.");
      nodes=workspace.nodes.map(node=>selected.has(node.id)?{...node,name:command.name,updatedAt:timestamp}:node);
    }
  }
  // Match the normal editor's invariant: deleted nodes cannot remain in tabs.
  const ids=new Set(nodes.filter(node=>node.kind==="file").map(node=>node.id));
  const openTabs=workspace.openTabs.filter(id=>ids.has(id));
  const activeFileId=ids.has(workspace.activeFileId)?workspace.activeFileId:openTabs[0]??nodes.find(node=>node.kind==="file"&&!workspaceFileBinaryMetadata(node,references))?.id??openTabs[0]??[...ids][0]??"";
  const entryFileId=workspace.entryFileId; // Application media operations never remove the text entry.
  if(activeFileId&&!openTabs.includes(activeFileId))openTabs.unshift(activeFileId);
  const nodeIds=new Set(nodes.map(node=>node.id));
  const expanded=workspace.expanded.filter(id=>nodeIds.has(id));
  return parseBuildWorkspaceMutation({...workspace,nodes,openTabs,activeFileId,entryFileId,expanded},retainedWorkspaceDraftReferences(nodes,references));
}
