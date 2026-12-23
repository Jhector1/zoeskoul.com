import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {RETAINED_BINARY_SOURCE_TRANSPORT,type RetainedBinaryReference,parseRetainedBinarySourceEnvelope,encodeRetainedBinarySource,type RetainedBinarySourcePayload} from "./retainedBinarySourceTransport";
import {createWorkspacePathResolver} from "@zoeskoul/learner-workspace/ide/fsTree";
import {assertBuildWorkspaceShape} from "./buildWorkspaceMutation";
import {EDITOR_REFERENCE_WORKSPACE_FORMAT} from "./editorReferenceWorkspaceFormat";

/** Explicit editor boundary: stripped nodes never travel as a bare workspace.
 * This is not a generic FullIDE, learner, Runner or publication snapshot. */
export {EDITOR_REFERENCE_WORKSPACE_FORMAT} from "./editorReferenceWorkspaceFormat";
export type EditorReferenceWorkspace=Readonly<{
  format:typeof EDITOR_REFERENCE_WORKSPACE_FORMAT;
  sourceVersion:number;
  workspace:WorkspaceStateV2;
  references:readonly (RetainedBinaryReference & {path:string})[];
}>;

/** Validate the exact envelope before any consumer takes a stripped workspace.
 * The reference list must account for every stripped binary and match its path.
 * This validates shape, not ownership; the server's revision authority supplies it. */
export function assertEditorReferenceWorkspace(value:EditorReferenceWorkspace):void {
  if(!value||value.format!==EDITOR_REFERENCE_WORKSPACE_FORMAT||!Number.isSafeInteger(value.sourceVersion)||value.sourceVersion<1||!Array.isArray(value.references))throw Error("Invalid editor reference revision.");
  const refs=new Map(value.references.map(ref=>[ref.nodeId,ref]));
  if(refs.size!==value.references.length)throw Error("Duplicate editor reference.");
  assertBuildWorkspaceShape(value.workspace,refs);
  if(value.references.length){
    const resolve=createWorkspacePathResolver(value.workspace.nodes);
    const retainedBinaries=value.references.map(({nodeId,mimeType,sizeBytes,checksum,path})=>{
      if(resolve(nodeId)!==path)throw Error("Editor reference path mismatch.");
      return {nodeId,mimeType,sizeBytes,checksum};
    });
    parseRetainedBinarySourceEnvelope({workspace:value.workspace,workspaceTransport:RETAINED_BINARY_SOURCE_TRANSPORT,retainedBinaries});
  }
}

/** The same retained-reference wire format and canonical validator used by
 * the source writer. A draft may rename/move/delete retained nodes or add
 * inline files. It may not introduce arbitrary references or change a digest. */
export function encodeEditorReferenceDraft(base:EditorReferenceWorkspace,draft:WorkspaceStateV2):RetainedBinarySourcePayload {
  assertEditorReferenceWorkspace(base);
  const nodes=new Map(draft.nodes.map(node=>[node.id,node]));
  const retainedBinaries:RetainedBinaryReference[]=[];
  for(const {nodeId,mimeType,sizeBytes,checksum} of base.references){
    const node=nodes.get(nodeId);
    if(!node)continue; // explicit deletion
    if(node.kind!=="file")throw Error("Retained binary node changed kind.");
    if(node.binary)continue; // explicitly supplied replacement bytes
    if(node.content!=="")throw Error("Retained binary node contains text.");
    retainedBinaries.push({nodeId,mimeType,sizeBytes,checksum});
  }
  assertBuildWorkspaceShape(draft,new Map(retainedBinaries.map(ref=>[ref.nodeId,ref])));
  const inline=encodeRetainedBinarySource(draft,base.workspace);
  retainedBinaries.push(...(inline.retainedBinaries??[]));
  if(!retainedBinaries.length)return inline;
  const payload:RetainedBinarySourcePayload={workspace:inline.workspace,workspaceTransport:RETAINED_BINARY_SOURCE_TRANSPORT,retainedBinaries};
  // Reject malformed descriptors before a network request, just as the server does.
  parseRetainedBinarySourceEnvelope(payload);
  return payload;
}

/** Rebase only the previously acknowledged retained descriptors. New inline files
 * remain inline until a later authoritative reference read. Never invent a hash. */
export function acknowledgeEditorReferenceDraft(base:EditorReferenceWorkspace,draft:WorkspaceStateV2,sourceVersion:number):EditorReferenceWorkspace {
  if(sourceVersion!==base.sourceVersion&&sourceVersion!==base.sourceVersion+1)throw Error("Invalid editor acknowledgement version.");
  encodeEditorReferenceDraft(base,draft);
  const nodes=new Map(draft.nodes.map(node=>[node.id,node]));
  const resolve=createWorkspacePathResolver(draft.nodes);
  const references=base.references.flatMap(ref=>{const node=nodes.get(ref.nodeId);return node?.kind==="file"&&!node.binary?[{...ref,path:resolve(ref.nodeId)}]:[];});
  const result:EditorReferenceWorkspace={format:EDITOR_REFERENCE_WORKSPACE_FORMAT,sourceVersion,workspace:draft,references};
  assertEditorReferenceWorkspace(result);
  return result;
}
