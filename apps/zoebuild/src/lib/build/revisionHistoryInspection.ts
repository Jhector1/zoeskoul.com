import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {ManagedBinaryCommittedRead,ManagedBinaryLegacyRead} from "./managedBinaryCommit";
import type {ManagedBinaryScope} from "./managedBinaryRevision";
import {projectVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";

/** Advisory history inspection only. Never a saveable WorkspaceStateV2.
 * Managed digests come from the verified immutable catalog, not R2 reads.
 * Restoring, executing or downloading still requires actual byte verification. */
export type RevisionInspectionSnapshot=Readonly<{nodes:readonly Readonly<{
  id:string;name:string;kind:"file"|"folder";parentId:string|null;content?:string;
  binary?:Readonly<{mimeType:string;sizeBytes:number;checksum:string}>;
}>[]}>;

export function projectRevisionHistoryInspection(input:Readonly<{
  scope:ManagedBinaryScope;sourceVersion:number;
  record:ManagedBinaryCommittedRead<WorkspaceStateV2>|ManagedBinaryLegacyRead<WorkspaceStateV2>;
}>):RevisionInspectionSnapshot {
  const {record}=input;
  const projected=record.kind==="managed"?projectVerifiedManagedBinaryWorkspace({
    scope:input.scope,sourceVersion:input.sourceVersion,revision:record.revision,stored:record.snapshot,
  }):null;
  const workspace=record.kind==="managed"?record.snapshot.workspace:parseBuildWorkspaceMutation(record.workspace);
  const references=new Map(projected?.references.map(ref=>[ref.nodeId,ref]));
  const nodes=workspace.nodes.map(node=>{
    const base={id:node.id,name:node.name,kind:node.kind,parentId:node.parentId};
    if(node.kind!=="file")return base;
    const ref=references.get(node.id);
    if(ref)return {...base,content:"",binary:{mimeType:ref.mimeType,sizeBytes:ref.sizeBytes,checksum:ref.checksum}};
    if(node.binary){
      // Legacy/inline content is already present in the DB snapshot. Derive
      // identity from bytes, rather than trusting an optional inline checksum.
      const bytes=Buffer.from(node.binary.data,"base64");
      if(bytes.length!==node.binary.sizeBytes||bytes.toString("base64")!==node.binary.data)throw Error("BUILD_HISTORY_INLINE_INVALID");
      return {...base,content:"",binary:{mimeType:node.binary.mimeType,sizeBytes:bytes.length,checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`}};
    }
    return {...base,content:node.content};
  });
  return {nodes};
}
