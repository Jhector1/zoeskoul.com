import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {isExportableV6Path} from "@zoeskoul/learner-workspace/fullide/workspaceDownloadV6";
import {resolveWorkspaceFileCapability} from "@zoeskoul/code-contracts";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {exactPathMap,projectVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {createVerifiedManagedBinaryReader,type ManagedBinaryScope} from "./managedBinaryRevision";
import type {ManagedBinaryCommittedRead,ManagedBinaryLegacyRead} from "./managedBinaryCommit";
import {streamVerifiedProjectZip,type ArchiveEntry} from "./projectFileArchive";
import {ZOE_SAVED_SOURCE_DOWNLOAD_BUDGET as budget} from "./savedSourceDownloadBudget";

export type SourceArchiveSelection={kind:"project"}|{kind:"file"|"folder";path:string}|{kind:"assets";nodeIds:string[]};
export function parseSavedSourceArchiveRequest(value:unknown):{sourceVersion:number;selection:SourceArchiveSelection}|null {
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const row=value as Record<string,unknown>,s=row.selection as Record<string,unknown>|undefined;
 if(Object.keys(row).sort().join(",")!=="selection,sourceVersion"||typeof row.sourceVersion!=="number"||!Number.isSafeInteger(row.sourceVersion)||row.sourceVersion<1||!s||typeof s!=="object"||Array.isArray(s))return null;
 const keys=Object.keys(s).sort().join(",");
 let selection:SourceArchiveSelection;
 if(s.kind==="project"&&keys==="kind")selection={kind:"project"};
 else if((s.kind==="file"||s.kind==="folder")&&keys==="kind,path"&&typeof s.path==="string"&&isExportableV6Path(s.path)&&!s.path.endsWith("/"))selection={kind:s.kind,path:s.path};
 else if(s.kind==="assets"&&keys==="kind,nodeIds"&&Array.isArray(s.nodeIds)&&s.nodeIds.length>0&&s.nodeIds.length<=ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles&&s.nodeIds.every(id=>typeof id==="string"&&id.length>0&&id.length<=128&&!/[\x00-\x1f\x7f]/.test(id))&&new Set(s.nodeIds).size===s.nodeIds.length)selection={kind:"assets",nodeIds:s.nodeIds as string[]};
 else return null;
 return {sourceVersion:row.sourceVersion,selection};
}
type RecordType=ManagedBinaryCommittedRead<WorkspaceStateV2>|ManagedBinaryLegacyRead<WorkspaceStateV2>;
const invalid=()=>new Error("INVALID_SAVED_SOURCE_ARCHIVE");
/** Plan the entire selected export before object IO. Reuse the authoritative
 * snapshot/manifest validator. Unrelated originals are never read. */
export function planSavedSourceArchive(input:{scope:ManagedBinaryScope;sourceVersion:number;record:RecordType;selection:SourceArchiveSelection;readObject:(key:string)=>Promise<Uint8Array|null>}){
 const {record,scope,sourceVersion,selection}=input;
 const workspace=record.kind==="managed"?record.snapshot.workspace:record.workspace;
 const refs=record.kind==="managed"?projectVerifiedManagedBinaryWorkspace({scope,sourceVersion,revision:record.revision,stored:record.snapshot}).references:[];
 const byRef=new Map(refs.map(ref=>[ref.nodeId,ref]));
 const readManaged=record.kind==="managed"?createVerifiedManagedBinaryReader({scope,sourceVersion,revision:record.revision,readObject:input.readObject}):null;
 const paths=exactPathMap(workspace.nodes),nodes=new Map(workspace.nodes.map(n=>[n.id,n]));
 const selectedIds=selection.kind==="assets"?new Set(selection.nodeIds):null;
 if(selection.kind==="folder"&&!workspace.nodes.some(n=>n.kind==="folder"&&paths.get(n.id)===selection.path))throw invalid();
 if(selection.kind==="file"&&!workspace.nodes.some(n=>n.kind==="file"&&paths.get(n.id)===selection.path))throw invalid();
 let total=0;const entries:ArchiveEntry[]=[];
 for(const node of workspace.nodes){
  const path=paths.get(node.id)!;
  if(!isExportableV6Path(path))continue;
  if(path.includes("\u0000")||path.endsWith("/"))throw invalid();
  if(selection.kind==="file"&&path!==selection.path||selection.kind==="folder"&&path!==selection.path&&!path.startsWith(selection.path+"/")||selectedIds&&!selectedIds.has(node.id))continue;
  if(node.kind==="folder"){if(selectedIds)throw invalid();entries.push({path,assetId:null,byteLength:0});continue;}
  const ref=byRef.get(node.id),capability=resolveWorkspaceFileCapability(node.name);
  if(!capability||selectedIds&&capability.storage!=="binary")throw invalid();
  let size:number;
  if(ref||node.binary){
   const binary=ref??node.binary!;
   if(capability.storage!=="binary"||capability.mimeType!==binary.mimeType||node.content!==""||!Number.isSafeInteger(binary.sizeBytes)||binary.sizeBytes<0)throw invalid();
   size=binary.sizeBytes;
  }else{
   if(capability.storage!=="text"||typeof node.content!=="string")throw invalid();
   size=Buffer.byteLength(node.content,"utf8");
   if(size>ZOEBUILD_PROJECT_LIMITS.maxTextFileBytes)throw invalid();
  }
  total+=size;if(size>budget.fileBytes||total>budget.totalBytes)throw invalid();
  entries.push({path,assetId:node.id,byteLength:size});
 }
 if(!entries.length||entries.length>budget.entries||selectedIds&&entries.length!==selectedIds.size||selection.kind==="file"&&entries.length!==1)throw invalid();
 async function read(entry:ArchiveEntry):Promise<Uint8Array>{
  const n=nodes.get(entry.assetId!);if(n?.kind!=="file")throw invalid();
  let bytes:Uint8Array;
  if(readManaged&&byRef.has(n.id))bytes=await readManaged(n.id);
  else if(n.binary){const b=n.binary;if(b.encoding!=="base64"||typeof b.data!=="string"||b.data.length!==4*Math.ceil(entry.byteLength/3))throw invalid();const decoded=Buffer.from(b.data,"base64");if(decoded.toString("base64")!==b.data||b.checksum!==undefined&&b.checksum!==`sha256:${createHash("sha256").update(decoded).digest("hex")}`)throw invalid();bytes=decoded;}
  else bytes=Buffer.from(n.content,"utf8");
  if(bytes.byteLength!==entry.byteLength)throw invalid();return bytes;
 }
 return {entries,read,stream:(signal?:AbortSignal)=>streamVerifiedProjectZip(entries,async function*(entry,abort){abort.throwIfAborted();const bytes=await read(entry);abort.throwIfAborted();yield bytes;},signal)};
}
