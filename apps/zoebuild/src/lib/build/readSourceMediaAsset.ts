import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {exactPathMap,projectVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {readVerifiedManagedBinary,validateManagedBinaryPath,type ManagedBinaryScope} from "./managedBinaryRevision";
import type {ManagedBinaryCommittedRead,ManagedBinaryLegacyRead} from "./managedBinaryCommit";
import {supportsSourceMediaDelivery} from "./sourceMediaDelivery";

/** Resolve exactly one file from an already authorized, immutable revision.
 * No hydration of sibling binaries and no caller-provided storage identity. */
export async function readSourceMediaAsset(input:Readonly<{
  scope:ManagedBinaryScope;sourceVersion:number;nodeId:string;
  record:ManagedBinaryCommittedRead<WorkspaceStateV2>|ManagedBinaryLegacyRead<WorkspaceStateV2>;
  readObject:(key:string)=>Promise<Uint8Array|null>;
}>):Promise<{bytes:Uint8Array;mimeType:string;fileName:string}|null> {
  const {record,scope,sourceVersion,nodeId}=input;
  const projection=record.kind==="managed"?projectVerifiedManagedBinaryWorkspace({scope,sourceVersion,revision:record.revision,stored:record.snapshot}):null;
  const workspace=record.kind==="managed"?record.snapshot.workspace:record.workspace;
  const paths=exactPathMap(workspace.nodes);
  const node=workspace.nodes.find(node=>node.id===nodeId);
  if(node?.kind!=="file"||node.content!=="")return null;
  const ref=projection?.references.find(ref=>ref.nodeId===nodeId);
  const mimeType=ref?.mimeType??node.binary?.mimeType;
  if(!mimeType||!supportsSourceMediaDelivery(node.name,mimeType))return null;
  validateManagedBinaryPath(paths.get(nodeId)!,mimeType);
  if(ref&&record.kind==="managed"){
    const bytes=await readVerifiedManagedBinary({scope,sourceVersion,revision:record.revision,nodeId,readObject:input.readObject});
    return {bytes,mimeType,fileName:node.name};
  }
  // Older saved source may contain inline native bytes, notably PDFs. Read only
  // the selected node and verify its encoding, budget and checksum if present.
  const binary=node.binary;
  if(!binary||binary.encoding!=="base64"||!Number.isSafeInteger(binary.sizeBytes)||binary.sizeBytes<1||binary.sizeBytes>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes||typeof binary.data!=="string"||binary.data.length!==4*Math.ceil(binary.sizeBytes/3))return null;
  const bytes=Buffer.from(binary.data,"base64");
  if(bytes.length!==binary.sizeBytes||bytes.toString("base64")!==binary.data|| (binary.checksum!==undefined&&binary.checksum!==`sha256:${createHash("sha256").update(bytes).digest("hex")}`))return null;
  return {bytes,mimeType,fileName:node.name};
}
