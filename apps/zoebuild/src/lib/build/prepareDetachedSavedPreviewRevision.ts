import {resolveVerificationPolicy} from "./operationVerificationPolicy";
import "server-only";
import {createHash} from "node:crypto";
import type {BuildProjectSpecification} from "@zoeskoul/build-application";
import {createRegisteredDetachedProductionBuildManifest} from "@zoeskoul/build-preparation";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {ManagedBinaryCommittedRead,ManagedBinaryLegacyRead} from "./managedBinaryCommit";
import {createVerifiedManagedBinaryReader,type ManagedBinaryScope} from "./managedBinaryRevision";
import {projectEditorReferenceWorkspace} from "./projectEditorReferenceWorkspace";

/** Build the canonical detached request from a trusted exact-revision record.
 * Managed objects are never hydrated into Base64. The server-only reader is
 * lazy: preparation does not contact R2 or expose a private storage key. */
export function prepareDetachedSavedPreviewRevision(input:Readonly<{
  scope:ManagedBinaryScope;sourceVersion:number;specification:BuildProjectSpecification;
  record:ManagedBinaryCommittedRead<WorkspaceStateV2>|ManagedBinaryLegacyRead<WorkspaceStateV2>;
  readObject:(key:string)=>Promise<Uint8Array|null>;
}>) {
  const {scope,sourceVersion,record}=input;
  const {workspace,references}=projectEditorReferenceWorkspace({scope,sourceVersion,record});
  const {request,binaryFiles}=createRegisteredDetachedProductionBuildManifest({buildProjectId:scope.buildProjectId,sourceVersion,specification:input.specification,workspace},references);
  const policy=resolveVerificationPolicy({boundary:"preview",sourceVersion,files:request.files});
  if(policy.kind!=="preview"||request.sourceVersion!==sourceVersion||request.buildProjectId!==scope.buildProjectId)
    throw Error("PREVIEW_SOURCE_IDENTITY_INVALID");
  const managed=new Map(references.map(ref=>[ref.path,ref.nodeId]));
  const inline=new Map(binaryFiles.map(file=>[file.path,file]));
  const descriptors=new Map(request.binaryManifest.map(file=>[file.path,file]));
  const readManaged=record.kind==="managed"?createVerifiedManagedBinaryReader({scope,sourceVersion,revision:record.revision,readObject:input.readObject}):null;
  return {request,async readBinary(path:string):Promise<Uint8Array>{
    const descriptor=descriptors.get(path);
    if(!descriptor)throw Error("PREVIEW_BINARY_NOT_FOUND");
    const id=managed.get(path),file=inline.get(path);
    const bytes=id&&readManaged?await readManaged(id):file?Buffer.from(file.data,"base64"):null;
    if(!bytes||bytes.byteLength!==descriptor.sizeBytes||`sha256:${createHash("sha256").update(bytes).digest("hex")}`!==descriptor.checksum)throw Error("PREVIEW_BINARY_INTEGRITY_FAILURE");
    return bytes;
  }};
}
