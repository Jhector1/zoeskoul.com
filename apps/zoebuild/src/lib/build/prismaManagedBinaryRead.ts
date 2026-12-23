import "server-only";
/** Trusted, owner-scoped read adapter. Never return an R2 key or stripped source. */
import type {PrismaClient} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {initialWorkspaceOperationId,initialWorkspaceWhere} from "./initialWorkspaceAuthority";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import {resolveOwnedBuildWorkspace} from "./managedBinaryReadPolicy";
import {projectRevisionHistoryInspection,type RevisionInspectionSnapshot} from "./revisionHistoryInspection";

export function isManagedBinaryReadCutoverEnabled(): boolean {
  return true;
}

/**
 * Legacy projects still use the existing workspace when no managed revision
 * exists. The current owner and exact version are rechecked by the
 * transaction port; immutable R2 bytes are verified before returning.
 * The private R2 secret file is NOT opened until a managed binding needs bytes.
 */
export async function readCanonicalOwnedBuildWorkspace(input: Readonly<{
  client: PrismaClient;
  ownerId: string;
  buildProjectId: string;
  sourceVersion: number;
  legacyWorkspace: unknown;
  readObject?: typeof readManagedBinaryR2Object;
}>): Promise<WorkspaceStateV2> {
  return resolveOwnedBuildWorkspace({
    enabled: true,
    scope: {ownerId:input.ownerId,buildProjectId:input.buildProjectId},
    sourceVersion:input.sourceVersion,
    legacyWorkspace:input.legacyWorkspace,
    port: createPrismaManagedBinaryPort(input.client),
    readObject: input.readObject ?? readManagedBinaryR2Object,
  });
}

/** Only the initial-generation/editor authority may select this private head.
 * Never use it for a saved preview, publication, history restore or source
 * attestation. Version zero has no saved revision or managed manifest. */
export async function readOwnedUncommittedBuildWorkspace(input: Readonly<{
  client: PrismaClient; ownerId: string; buildProjectId: string;
}>): Promise<WorkspaceStateV2 | null> {
  if (!input.ownerId || !input.buildProjectId) return null;
  const row = await input.client.codeProject.findFirst({where:initialWorkspaceWhere(input),
    select:{workspace:true,creationRequestKey:true}});
  if (!row || !initialWorkspaceOperationId(row.creationRequestKey)) return null;
  return parseBuildWorkspaceMutation(row.workspace);
}

/** History lists/diffs are metadata inspections, not claims that the current
 * R2 bytes are available. The same exact revision port validates ownership,
 * manifest pins and snapshot identity. No storage credentials or R2 IO. */
export async function readOwnedBuildRevisionInspection(input:Readonly<{
  client:PrismaClient;ownerId:string;buildProjectId:string;sourceVersion:number;
}>):Promise<RevisionInspectionSnapshot> {
  const scope={ownerId:input.ownerId,buildProjectId:input.buildProjectId};
  const record=await createPrismaManagedBinaryPort(input.client).readOwnedRevision({scope,sourceVersion:input.sourceVersion});
  if(!record)throw Error("MANAGED_READ_REVISION_NOT_FOUND");
  return projectRevisionHistoryInspection({scope,sourceVersion:input.sourceVersion,record});
}

/** Exact owner-scoped editor projection. Never hydrate a managed object or
 * expose storage keys. Legacy inline files remain available as before. */
export async function readOwnedEditorReferenceWorkspace(input:Readonly<{
  client:PrismaClient;ownerId:string;buildProjectId:string;sourceVersion:number;
}>):Promise<import("./editorReferenceWorkspace").EditorReferenceWorkspace> {
  const scope={ownerId:input.ownerId,buildProjectId:input.buildProjectId};
  const record=await createPrismaManagedBinaryPort(input.client).readOwnedRevision({scope,sourceVersion:input.sourceVersion});
  if(!record)throw Error("MANAGED_READ_REVISION_NOT_FOUND");
  const {projectEditorReferenceWorkspace}=await import("./projectEditorReferenceWorkspace");
  return projectEditorReferenceWorkspace({scope,sourceVersion:input.sourceVersion,record});
}
