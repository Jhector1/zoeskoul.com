import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {exactPathMap,projectVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {readVerifiedManagedBinary,validateManagedBinaryPath,type ManagedBinaryScope,type ManagedBinaryBinding} from "./managedBinaryRevision";
import type {ManagedBinaryCommittedRead,ManagedBinaryLegacyRead} from "./managedBinaryCommit";
import {supportsSourceMediaDelivery} from "./sourceMediaDelivery";

/** Resolve exactly one file from an already authorized, immutable revision.
 * No hydration of sibling binaries and no caller-provided storage identity. */
type Selection=Readonly<{
  scope:ManagedBinaryScope;sourceVersion:number;nodeId:string;
  record:ManagedBinaryCommittedRead<WorkspaceStateV2>|ManagedBinaryLegacyRead<WorkspaceStateV2>;
}>;
/** Resolve selected immutable metadata before doing any object IO. */
export function resolveSourceMediaAsset(input:Selection):{kind:"managed";binding:ManagedBinaryBinding;mimeType:string;fileName:string}|{kind:"inline";binary:NonNullable<Extract<WorkspaceStateV2["nodes"][number],{kind:"file"}>["binary"]>;mimeType:string;fileName:string}|null {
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
    const binding=record.revision.bindings.find(item=>item.nodeId===nodeId);
    if(!binding)return null;
    return {kind:"managed",binding,mimeType,fileName:node.name};
  }
  // Older saved source may contain inline native bytes, notably PDFs. Read only
  // the selected node and verify its encoding, budget and checksum if present.
  return node.binary?{kind:"inline",binary:node.binary,mimeType,fileName:node.name}:null;
}
export async function readSourceMediaAsset(input:Selection&Readonly<{readObject:(key:string)=>Promise<Uint8Array|null>}>):Promise<{bytes:Uint8Array;mimeType:string;fileName:string}|null>{
  const selected=resolveSourceMediaAsset(input);
  if(!selected)return null;
  const {mimeType,fileName}=selected;
  if(selected.kind==="managed"){
    if(input.record.kind!=="managed")return null;
    const bytes=await readVerifiedManagedBinary({...input,revision:input.record.revision});
    return {bytes,mimeType,fileName};
  }
  const binary=selected.binary;
  if(!binary||binary.encoding!=="base64"||!Number.isSafeInteger(binary.sizeBytes)||binary.sizeBytes<1||binary.sizeBytes>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes||typeof binary.data!=="string"||binary.data.length!==4*Math.ceil(binary.sizeBytes/3))return null;
  const bytes=Buffer.from(binary.data,"base64");
  if(bytes.length!==binary.sizeBytes||bytes.toString("base64")!==binary.data|| (binary.checksum!==undefined&&binary.checksum!==`sha256:${createHash("sha256").update(bytes).digest("hex")}`))return null;
  return {bytes,mimeType,fileName};
}
