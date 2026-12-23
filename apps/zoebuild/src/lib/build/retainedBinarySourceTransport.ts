import type {BinaryFileContent,WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";

/** A wire-only representation. A retained node is never a valid canonical
 * workspace until the exact acknowledged base revision has been resolved. */
export const RETAINED_BINARY_SOURCE_TRANSPORT="retained-binary-source-v1" as const;
export type RetainedBinaryReference=Readonly<{nodeId:string;mimeType:string;sizeBytes:number;checksum:string}>;
export type RetainedBinarySourcePayload=Readonly<{workspace:WorkspaceStateV2;workspaceTransport?:typeof RETAINED_BINARY_SOURCE_TRANSPORT;retainedBinaries?:readonly RetainedBinaryReference[]}>;
const digest=/^sha256:[a-f0-9]{64}$/;
const record=(value:unknown):Record<string,unknown>|null=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;

/** Compare actual bytes, never merely a caller-provided checksum. Rename and
 * move can retain the exact bytes; copies/new uploads remain inline. */
export function sameRetainedBinary(a:BinaryFileContent|undefined,b:BinaryFileContent|undefined):boolean {
  return !!a&&!!b&&a.encoding==="base64"&&b.encoding==="base64"&&a.mimeType===b.mimeType&&a.sizeBytes===b.sizeBytes&&a.checksum===b.checksum&&a.data===b.data;
}
export function encodeRetainedBinarySource(workspace:WorkspaceStateV2,base:WorkspaceStateV2):RetainedBinarySourcePayload {
  const old=new Map(base.nodes.map(node=>[node.id,node]));
  const retainedBinaries:RetainedBinaryReference[]=[];
  const nodes=workspace.nodes.map(node=>{
    const prior=old.get(node.id);
    if(node.kind!=="file"||node.content!==""||prior?.kind!=="file"||!node.binary||!node.id||node.id.length>128||!node.binary.checksum||!digest.test(node.binary.checksum)||!Number.isSafeInteger(node.binary.sizeBytes)||node.binary.sizeBytes<1||!sameRetainedBinary(node.binary,prior.binary))return node;
    const {binary,...withoutBinary}=node;
    retainedBinaries.push({nodeId:node.id,mimeType:binary.mimeType,sizeBytes:binary.sizeBytes,checksum:binary.checksum!});
    return withoutBinary;
  });
  return retainedBinaries.length?{workspace:{...workspace,nodes},workspaceTransport:RETAINED_BINARY_SOURCE_TRANSPORT,retainedBinaries}:{workspace};
}

/** Parse the explicit wire format before any DB or object read. Plain old
 * workspace payloads remain unchanged. Unknown or ambiguous formats fail closed. */
export function parseRetainedBinarySourceEnvelope(body:Record<string,unknown>):{workspace:Record<string,unknown>;references:readonly RetainedBinaryReference[]}|null {
  const invalid=()=>{throw Error("Invalid retained binary source envelope.");};
  if(body.workspaceTransport===undefined&&body.retainedBinaries===undefined)return null;
  if(body.workspaceTransport!==RETAINED_BINARY_SOURCE_TRANSPORT||!Array.isArray(body.retainedBinaries)||!body.retainedBinaries.length||body.retainedBinaries.length>ZOEBUILD_PROJECT_LIMITS.maxFiles)return invalid();
  const workspace=record(body.workspace);
  if(!workspace||!Array.isArray(workspace.nodes)||workspace.nodes.length>ZOEBUILD_PROJECT_LIMITS.maxNodes)return invalid();
  const byId=new Map<string,Record<string,unknown>>();
  for(const raw of workspace.nodes){const node=record(raw);if(!node||typeof node.id!=="string"||!node.id||byId.has(node.id))return invalid();byId.set(node.id,node);}
  const ids=new Set<string>();let total=0;
  const references:RetainedBinaryReference[]=[];
  for(const raw of body.retainedBinaries){
    const ref=record(raw);
    if(!ref||Object.keys(ref).length!==4||typeof ref.nodeId!=="string"||!ref.nodeId||ref.nodeId.length>128||ids.has(ref.nodeId)||typeof ref.mimeType!=="string"||ref.mimeType.length>128||typeof ref.checksum!=="string"||!digest.test(ref.checksum)||typeof ref.sizeBytes!=="number"||!Number.isSafeInteger(ref.sizeBytes)||ref.sizeBytes<1||ref.sizeBytes>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)return invalid();
    const target=byId.get(ref.nodeId);
    if(!target||target.kind!=="file"||target.content!==""||Object.hasOwn(target,"binary"))return invalid();
    total+=ref.sizeBytes;if(total>ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes)return invalid();
    ids.add(ref.nodeId);references.push({nodeId:ref.nodeId,mimeType:ref.mimeType,sizeBytes:ref.sizeBytes,checksum:ref.checksum});
  }
  return {workspace,references};
}

/** Reuse only the exact node from the authorized base. The caller still runs
 * the normal canonical workspace validator and revision CAS after resolution. */
export function materializeRetainedBinarySource(input:NonNullable<ReturnType<typeof parseRetainedBinarySourceEnvelope>>,base:WorkspaceStateV2):unknown {
  const prior=new Map(base.nodes.map(node=>[node.id,node]));
  const binaries=new Map<string,BinaryFileContent>();
  for(const ref of input.references){
    const node=prior.get(ref.nodeId),binary=node?.kind==="file"?node.binary:undefined;
    if(!binary||binary.encoding!=="base64"||binary.mimeType!==ref.mimeType||binary.sizeBytes!==ref.sizeBytes||binary.checksum!==ref.checksum)throw Error("Retained binary does not match the saved revision.");
    binaries.set(ref.nodeId,binary);
  }
  return {...input.workspace,nodes:(input.workspace.nodes as Record<string,unknown>[]).map(node=>binaries.has(String(node.id))?{...node,binary:binaries.get(String(node.id))}:node)};
}
