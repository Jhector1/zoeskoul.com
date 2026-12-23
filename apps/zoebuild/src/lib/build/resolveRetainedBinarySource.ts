import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {WorkspaceBinaryReferences} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import {BuildSourceConflictError,BuildSourceInputError} from "@zoeskoul/build-application";
import {isDeepStrictEqual} from "node:util";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {projectEditorReferenceWorkspace} from "./projectEditorReferenceWorkspace";
import {assertBuildWorkspaceShape,parseBuildWorkspaceMutation,BuildWorkspaceMutationError} from "./buildWorkspaceMutation";
import type {ManagedBinaryCommittedRead} from "./managedBinaryCommit";
import {matchesManagedBinaryReference,type ManagedBinaryScope} from "./managedBinaryRevision";
import {parseRetainedBinarySourceEnvelope,materializeRetainedBinarySource} from "./retainedBinarySourceTransport";

/** Server-only proof. The stripped workspace is usable only with this exact
 * authorized base record and descriptor map. Never serialize this proof. */
export type VerifiedRetainedBinaryBase=Readonly<{record:ManagedBinaryCommittedRead<WorkspaceStateV2>;references:WorkspaceBinaryReferences}>;
export function reuseVerifiedRetainedBinaryBase(proof:VerifiedRetainedBinaryBase,existing:ManagedBinaryCommittedRead<WorkspaceStateV2>,scope:ManagedBinaryScope,sourceVersion:number):WorkspaceStateV2 {
  if(proof.record.revision.ownerId!==scope.ownerId||proof.record.revision.buildProjectId!==scope.buildProjectId||proof.record.revision.sourceVersion!==sourceVersion||
     !isDeepStrictEqual(proof.record.revision,existing.revision)||!isDeepStrictEqual(proof.record.snapshot,existing.snapshot))
    throw new BuildSourceInputError("Retained media base changed. Reload before retrying.");
  const bindings=new Map(existing.revision.bindings.map(binding=>[binding.nodeId,binding]));
  for(const [id,reference] of proof.references)if(!matchesManagedBinaryReference(bindings.get(id),reference))throw new BuildSourceInputError("Retained media differs from the saved revision. Reload before retrying.");
  return existing.snapshot.workspace;
}

/** Resolve an exact immutable base without reading managed object bytes. Inline
 * legacy binary references still resolve against the saved inline bytes. */
export function resolveManagedRetainedWorkspace(envelope:NonNullable<ReturnType<typeof parseRetainedBinarySourceEnvelope>>,record:ManagedBinaryCommittedRead<WorkspaceStateV2>,scope:ManagedBinaryScope,sourceVersion:number):{workspace:WorkspaceStateV2;verifiedBase:VerifiedRetainedBinaryBase} {
  const projection=projectEditorReferenceWorkspace({scope,sourceVersion,record});
  const bindings=new Map(record.revision.bindings.map(binding=>[binding.nodeId,binding]));
  const managed=new Map<string,typeof envelope.references[number]>();
  const inline:typeof envelope.references[number][]=[];
  for(const reference of envelope.references){
    const binding=bindings.get(reference.nodeId);
    if(!binding){inline.push(reference);continue;}
    if(!matchesManagedBinaryReference(binding,reference))throw new BuildSourceInputError("Retained media differs from the saved revision. Reload before retrying.");
    managed.set(reference.nodeId,reference);
  }
  const workspace=materializeRetainedBinarySource({...envelope,references:inline},projection.workspace);
  assertBuildWorkspaceShape(workspace,managed);
  // The only consumer is the existing source command with the server proof.
  return {workspace:workspace as WorkspaceStateV2,verifiedBase:{record,references:managed}};
}

/** Read the owner-scoped saved base; the writer independently enforces CAS. */
export async function resolveRetainedBinarySource(input:{client:PrismaClient;ownerId:string;buildProjectId:string;baseVersion:number;body:Record<string,unknown>}):Promise<{workspace:unknown;verifiedBase?:VerifiedRetainedBinaryBase}|null> {
  let envelope:ReturnType<typeof parseRetainedBinarySourceEnvelope>;
  try{envelope=parseRetainedBinarySourceEnvelope(input.body);}catch{throw new BuildSourceInputError("Invalid retained binary source envelope.");}
  if(!envelope)return {workspace:input.body.workspace};
  const {client,ownerId,buildProjectId,baseVersion}=input;
  const scope={ownerId,buildProjectId};
  const head=await client.buildProject.findFirst({where:{id:buildProjectId,status:{not:"archived"},codeProject:{ownerId,archivedAt:null}},select:{codeProject:{select:{title:true,currentVersion:true,updatedAt:true}}}});
  if(!head)return null;
  if(head.codeProject.currentVersion!==baseVersion)throw new BuildSourceConflictError({serverVersion:head.codeProject.currentVersion,serverUpdatedAt:head.codeProject.updatedAt.toISOString(),title:head.codeProject.title});
  const record=await createPrismaManagedBinaryPort(client).readOwnedRevision({scope,sourceVersion:baseVersion});
  if(!record)return null;
  try{return record.kind==="managed"?resolveManagedRetainedWorkspace(envelope,record,scope,baseVersion):{workspace:materializeRetainedBinarySource(envelope,parseBuildWorkspaceMutation(record.workspace))};}
  catch(error){if(error instanceof BuildWorkspaceMutationError)throw error;throw new BuildSourceInputError("Retained media differs from the saved revision. Reload before retrying.");}
}
