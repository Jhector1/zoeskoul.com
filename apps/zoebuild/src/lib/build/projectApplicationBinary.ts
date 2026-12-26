import type {WorkspaceBinaryReferences} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import {workspaceFileBinaryMetadata,type WorkspaceBinaryMetadata} from "@zoeskoul/learner-workspace/lib/ide/workspaceFileContent";
import type {BinaryFileContent,FileNode,WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {resolveWorkspaceFileCapability,workspaceBase64DecodedByteLength} from "@zoeskoul/code-contracts";

/** Shared browser/server candidate mutation. Neither this helper nor its inputs
 * authorize a save. The existing source writer validates and commits the result. */
export const MAX_APPLICATION_IMAGE_BYTES=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
const fail=():never=>{throw Error("APPLICATION_BINARY_REPLACEMENT_INVALID");};
export function applicationBinaryPath(source:WorkspaceStateV2,id:string):string {
 const byId=new Map(source.nodes.map(node=>[node.id,node]));
 if(byId.size!==source.nodes.length)return fail();
 let node=byId.get(id);
 if(!node)return fail();
 const parts:string[]=[],seen=new Set<string>();
 while(node){
  if(seen.has(node.id)||!node.name||node.name!==node.name.trim()||node.name==="."||node.name===".."||/[\\/\x00-\x1f]/.test(node.name))return fail();
  seen.add(node.id);parts.unshift(node.name);
  if(node.parentId===null)break;
  node=byId.get(node.parentId);if(!node||node.kind!=="folder")return fail();
 }
 return parts.join("/");
}
export type ApplicationBinaryReplacement=Readonly<{nodeId:string;expectedPath:string;expected:Readonly<BinaryFileContent|WorkspaceBinaryMetadata>;next:Readonly<BinaryFileContent>}>;
/** Replace all explicitly identified binary nodes or none. Keep text references,
 * node identity, folder placement and editor state exactly as they were. */
export function replaceApplicationBinaryNodes(source:WorkspaceStateV2,replacements:readonly ApplicationBinaryReplacement[],timestamp:number,references?:WorkspaceBinaryReferences):WorkspaceStateV2 {
 if(!Number.isSafeInteger(timestamp)||timestamp<0||!replacements.length)return fail();
 const byId=new Map(source.nodes.map(node=>[node.id,node]));
 if(byId.size!==source.nodes.length)return fail();
 const changed=new Map<string,FileNode>();
 for(const item of replacements){
  const node=byId.get(item.nodeId),next=item.next,expected=item.expected;
  const actual=node?.kind==="file"?workspaceFileBinaryMetadata(node,references):undefined;
  if(changed.has(item.nodeId)||node?.kind!=="file"||node.content!==""||!actual||
   applicationBinaryPath(source,node.id)!==item.expectedPath||
   actual.mimeType!==expected.mimeType||actual.sizeBytes!==expected.sizeBytes||actual.checksum!==expected.checksum||
   (node.binary ? !("data" in expected)||node.binary.encoding!==expected.encoding||node.binary.data!==expected.data
      : "data" in expected||!actual.checksum)||
   next.encoding!=="base64"||next.mimeType!==actual.mimeType||resolveWorkspaceFileCapability(node.name)?.mimeType!==next.mimeType||
   !Number.isSafeInteger(next.sizeBytes)||next.sizeBytes<1||next.sizeBytes>MAX_APPLICATION_IMAGE_BYTES||
   !/^sha256:[0-9a-f]{64}$/.test(next.checksum??"")||/\s/.test(next.data)||workspaceBase64DecodedByteLength(next.data)!==next.sizeBytes)return fail();
  changed.set(node.id,{...node,binary:{...next},updatedAt:timestamp});
 }
 return {...source,nodes:source.nodes.map(node=>changed.get(node.id)??node)};
}
