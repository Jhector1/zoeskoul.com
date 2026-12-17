import "server-only";
/** Trusted, owner-scoped read adapter. Never return an R2 key or stripped source. */
import type {PrismaClient} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {initialWorkspaceOperationId,initialWorkspaceWhere} from "./initialWorkspaceAuthority";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import {resolveOwnedBuildWorkspace} from "./managedBinaryReadPolicy";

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
