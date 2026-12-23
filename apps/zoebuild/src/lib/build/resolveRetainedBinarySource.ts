import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {BuildSourceConflictError,BuildSourceInputError} from "@zoeskoul/build-application";
import {isDeepStrictEqual} from "node:util";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {hydrateVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import type {ManagedBinaryCommittedRead} from "./managedBinaryCommit";
import type {ManagedBinaryScope} from "./managedBinaryRevision";
import {parseRetainedBinarySourceEnvelope,materializeRetainedBinarySource} from "./retainedBinarySourceTransport";

// Server-only proof of exact, verified hydration. Never accepted from JSON.
export type VerifiedRetainedBinaryBase=Readonly<{record:ManagedBinaryCommittedRead<WorkspaceStateV2>;workspace:WorkspaceStateV2}>;
export function reuseVerifiedRetainedBinaryBase(proof:VerifiedRetainedBinaryBase,existing:ManagedBinaryCommittedRead<WorkspaceStateV2>,scope:ManagedBinaryScope,sourceVersion:number):WorkspaceStateV2 {
  if(proof.record.revision.ownerId!==scope.ownerId||proof.record.revision.buildProjectId!==scope.buildProjectId||proof.record.revision.sourceVersion!==sourceVersion||
     !isDeepStrictEqual(proof.record.revision,existing.revision)||!isDeepStrictEqual(proof.record.snapshot,existing.snapshot))
    throw new BuildSourceInputError("Retained media base changed. Reload before retrying.");
  return proof.workspace;
}

/** Read the exact, owner-scoped saved base before the existing source writer.
 * Do not trust object keys, asset IDs, URLs or a caller-selected historical
 * revision. The normal writer still independently enforces source CAS. */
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
  const base=parseBuildWorkspaceMutation(record.kind==="managed"?await hydrateVerifiedManagedBinaryWorkspace({scope,sourceVersion:baseVersion,revision:record.revision,stored:record.snapshot,readObject:readManagedBinaryR2Object}):record.workspace);
  try{return {workspace:materializeRetainedBinarySource(envelope,base),...(record.kind==="managed"?{verifiedBase:{record,workspace:base}}:{})};}
  catch{throw new BuildSourceInputError("Retained media differs from the saved revision. Reload before retrying.");}
}
