import "server-only";
import {isDeepStrictEqual} from "node:util";
import type {Prisma} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {ManagedBinaryRevisionError,validateManagedBinaryRevision,type ManagedBinaryRevision,type ManagedBinaryScope} from "./managedBinaryRevision";
import {readManagedOriginalAuthorityInTransaction} from "./managedOriginalAuthorityInTransaction";
import {assertManagedVariantPins} from "./managedBinaryVariantPins";
import {hasVersionedManagedBinaryRevisionDigest,matchesManagedBinaryRevisionDigest} from "./managedBinaryRevisionDigest";
import type {ManagedBinaryCommittedRead,ManagedBinaryLegacyRead} from "./managedBinaryCommit";
const fail=(code:string):never=>{throw new ManagedBinaryRevisionError(code);};

/** Single owner-scoped metadata reader. Call in an existing RepeatableRead or
 * Serializable transaction. Omit sourceVersion only for a current-head read.
 * No R2 access, storage accounting, or browser-visible object keys. */
export async function readManagedBinaryRevisionInTransaction(tx:Prisma.TransactionClient,input:Readonly<{scope:ManagedBinaryScope;sourceVersion?:number}>):Promise<(ManagedBinaryCommittedRead<WorkspaceStateV2>&Readonly<{nativeAssetIds:readonly string[];missingCatalogIds?:readonly string[];replacement?:{sourceAssetId:string;replacementAssetId:string}}>)|ManagedBinaryLegacyRead<WorkspaceStateV2>|null>{
  const scope=input.scope;
  const project = await tx.buildProject.findFirst({
    where: {id: scope.buildProjectId, status: {not: "archived"},
      codeProject: {ownerId: scope.ownerId, archivedAt: null}},
    select: {codeProject: {select: {id: true, currentVersion: true, workspace: true}}},
  });
  if (!project) return null;
  const sourceVersion = input.sourceVersion ?? project.codeProject.currentVersion;
  // The current-head inventory may inspect a project before its first saved
  // revision. The exact-version reader continues to reject version zero.
  if (input.sourceVersion === undefined && sourceVersion === 0) {
    return {kind: "legacy" as const, workspace: project.codeProject.workspace as unknown as WorkspaceStateV2};
  }
  if (sourceVersion > project.codeProject.currentVersion ||
      !Number.isSafeInteger(sourceVersion) || sourceVersion < 1) return null;
  const source = await tx.codeProjectRevision.findUnique({
    where: {projectId_version: {projectId: project.codeProject.id,
      version: sourceVersion}}, select: {snapshot: true, meta: true},
  });
  // Read the actual head for the current version; legacy head-only saves
  // may have no history record (or a distinct editor-state snapshot).
  const current = sourceVersion === project.codeProject.currentVersion;
  const workspace = current ? project.codeProject.workspace : source?.snapshot;
  if (!workspace) return null;
  const managed = await tx.buildManagedBinaryRevision.findUnique({
    where: {buildProjectId_sourceVersion: {
      buildProjectId: scope.buildProjectId, sourceVersion: sourceVersion,
    }},
  });
  const metadata = source?.meta;
  const marked = Boolean(metadata && typeof metadata === "object" &&
    Object.prototype.hasOwnProperty.call(metadata, "managedBinaryRevisionDigest"));
  if (!managed) {
    if (marked) return fail("MANAGED_DB_MARKED_MANIFEST_MISSING");
    return {kind: "legacy" as const, workspace: workspace as unknown as WorkspaceStateV2};
  }
  if (!marked) return fail("MANAGED_DB_MANIFEST_MARKER_MISSING");
  if (!source || (current && !isDeepStrictEqual(source.snapshot, workspace))) {
    return fail("MANAGED_DB_SOURCE_HISTORY_MISMATCH");
  }
  if (managed.ownerId !== scope.ownerId) {
    return fail("MANAGED_DB_OWNER_MISMATCH");
  }
  const revision = validateManagedBinaryRevision(
    managed.manifest as unknown as ManagedBinaryRevision,
    scope, sourceVersion,
  );
  if(hasVersionedManagedBinaryRevisionDigest(metadata)&&!matchesManagedBinaryRevisionDigest(metadata,revision))return fail("MANAGED_DB_MANIFEST_INTEGRITY_FAILED");
  const {nativeIds,missingCatalogIds}=await readManagedOriginalAuthorityInTransaction(tx,revision,"read",true);
  if (revision.bindings.some(item=>item.variant !== undefined)) {
    const pins = await tx.buildManagedBinaryVariantPin.findMany({where:{
      ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,sourceVersion:sourceVersion,
    }});
    assertManagedVariantPins(revision,pins);
  }
  const promotion=metadata&&typeof metadata==="object"&&!Array.isArray(metadata)?metadata.managedImageReplacement:null;
  const replacement=promotion&&typeof promotion==="object"&&!Array.isArray(promotion)&&
    typeof promotion.sourceAssetId==="string"&&typeof promotion.replacementAssetId==="string"&&typeof promotion.operationId==="string"
    ?{sourceAssetId:promotion.sourceAssetId,replacementAssetId:promotion.replacementAssetId}:undefined;
  return {kind: "managed" as const,...(replacement?{replacement}:{}),
    revision,nativeAssetIds:nativeIds,...(missingCatalogIds?{missingCatalogIds}:{}),
    snapshot: {format: "zoebuild-r2-binary-snapshot-v1" as const,
      sourceVersion: sourceVersion,
      workspace: workspace as unknown as WorkspaceStateV2},
  };
}
