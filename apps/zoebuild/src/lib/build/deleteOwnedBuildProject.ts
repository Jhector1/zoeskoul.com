import "server-only";

import type { Prisma } from "@zoeskoul/db";

/** Project deletion must never silently discard payment records or leave remote resources. */
export type DeletionBlocker =
  | "BUILD_DELETE_ORDERS_PRESENT"
  | "BUILD_DELETE_EXTERNAL_CONNECTIONS"
  | "BUILD_DELETE_EXTERNAL_RESOURCES"
  | "BUILD_DELETE_ACTIVE_WORK";

export class BuildProjectDeleteBlockedError extends Error {
  constructor(readonly code: DeletionBlocker) {
    super(code);
    this.name = "BuildProjectDeleteBlockedError";
  }
}

export type DeletionSafety = Readonly<{
  orderCount: number;
  hasExternalConnections: boolean;
  hasExternalResources: boolean;
  hasActiveWork: boolean;
}>;

export function checkBuildProjectDeletion(safety: DeletionSafety): DeletionBlocker | null {
  if (safety.orderCount > 0) return "BUILD_DELETE_ORDERS_PRESENT";
  if (safety.hasExternalConnections) return "BUILD_DELETE_EXTERNAL_CONNECTIONS";
  if (safety.hasExternalResources) return "BUILD_DELETE_EXTERNAL_RESOURCES";
  if (safety.hasActiveWork) return "BUILD_DELETE_ACTIVE_WORK";
  return null;
}


/**
 * Shared, fail-closed eligibility evaluation for preflight and the final write.
 * The worker re-evaluates every blocker in its final Serializable transaction.
 */
export async function assessOwnedBuildProjectDeletion(
  tx: Prisma.TransactionClient,
  input: Readonly<{ ownerId: string; buildProjectId: string; expectedTitle: string }>,
  options: Readonly<{ allowFlyRetirement?: boolean; deletionRunId?: string }> = {},
) {
    const project = await tx.buildProject.findFirst({
      where: { id: input.buildProjectId, codeProject: { ownerId: input.ownerId } },
      select: {
        id: true, codeProjectId: true, codeProject: { select: { title: true } },
        commerceStore: { select: {
          id: true, _count: { select: { orders: true } },
          providerConnections: { select: { provider: true, externalAccountRef: true,
            credentialsSecretRef: true, storefrontSecretRef: true, webhookSecretRef: true } },
        } },
        runs: { where: { OR:[{status:{in:["queued","running"]}},
          {provider:"zoebuild-hosted-publication-command-v1",status:"failed",errorCode:"HOSTED_PUBLICATION_RECONCILIATION_REQUIRED"}],
          ...(options.deletionRunId ? {id:{not:options.deletionRunId}} : {}) }, select: { id: true }, take: 1 },
        resources: { select: { type: true, provider: true, providerRef: true, secretRef: true, status: true } },
        deployments: { select: { providerRef: true, status: true } },
      },
    });
    if (!project) return { status: "not-found" as const };
    if (project.codeProject.title !== input.expectedTitle) return { status: "title-mismatch" as const };

    // A retained or pending private R2 object cannot be orphaned by a cascade.
    // Check regardless of feature flags; missing schema fails closed.
    const projectScope = { buildProjectId: project.id };
    const [managedRevisions, managedIntents, mediaAssets, artifacts, connectorBindings,
      pendingPublications, unresolvedMediaJobs, unresolvedOptimizations, activeCommerceGrants] = await Promise.all([
      tx.buildManagedBinaryRevision.count({where:projectScope}),
      tx.buildManagedBinaryUploadIntent.count({where:projectScope}),
      // Originals own their R2 keys; variants cascade from the original. A
      // project cascade is not evidence that those objects were removed.
      tx.buildMediaAsset.count({where:projectScope}),
      tx.buildArtifact.count({where:projectScope}),
      tx.connectorProjectBinding.count({where:projectScope}),
      tx.buildHostedPublicationOperation.count({where:{...projectScope,completedAt:null,supersededBy:null}}),
      // Preserve ambiguous dispatch/import and funding evidence. Do not infer
      // remote absence from a failed UI operation or an expired polling lease.
      tx.buildMediaGenerationJob.count({where:{...projectScope,OR:[
        {state:{notIn:["completed","failed"]}},
        {creditReservation:{is:{status:"reserved"}}},
      ]}}),
      tx.buildMediaOptimizationAttempt.count({where:{...projectScope,state:{not:"ready"}}}),
      tx.zoeBuildCandidateCommerceGrant.count({where:{projectId:project.id,OR:[
        {expiresAt:{gt:new Date()}},{busyToken:{not:null}},
      ]}}),
    ]);
    const blocked = checkBuildProjectDeletion({
      orderCount: project.commerceStore?._count.orders ?? 0,
      hasExternalConnections: connectorBindings > 0 || (project.commerceStore?.providerConnections ?? []).some(conn =>
        conn.provider !== "zoestore" || Boolean(conn.externalAccountRef || conn.credentialsSecretRef ||
          conn.storefrontSecretRef || conn.webhookSecretRef)),
      hasExternalResources: managedRevisions > 0 || managedIntents > 0 || mediaAssets > 0 || artifacts > 0 || project.resources.some(resource =>
        !(options.allowFlyRetirement && resource.type === "preview_origin" && ["zoebuild-fly-preview-v1","zoebuild-cloudflare-pages-preview-v1"].includes(resource.provider)) &&
        resource.status !== "deleted" && (Boolean(resource.providerRef || resource.secretRef) ||
          ["requested", "provisioning", "ready", "deleting"].includes(resource.status))) ||
        project.deployments.some(deployment => Boolean(deployment.providerRef)),
      hasActiveWork: project.runs.length > 0 || pendingPublications > 0 || unresolvedMediaJobs > 0 ||
        unresolvedOptimizations > 0 || activeCommerceGrants > 0 || project.deployments.some(deployment =>
        ["queued", "building", "deploying"].includes(deployment.status)),
    });
    if (blocked) throw new BuildProjectDeleteBlockedError(blocked);

    return { status: "safe" as const, project };
}


/** Finalization is transaction-local and only called by the durable worker
 * after its exact cleanup journal, archived owner and Runner drain are verified.
 * External records and credit accounting are never discarded speculatively. */
export async function finalizeOwnedBuildProjectDeletion(
  tx: Prisma.TransactionClient,
  input: Readonly<{ownerId:string; buildProjectId:string; expectedTitle:string}>,
  deletionRunId: string,
): Promise<void> {
  const assessed=await assessOwnedBuildProjectDeletion(tx,input,{deletionRunId});
  if(assessed.status!=="safe")throw Error("BUILD_DELETE_IDENTITY_CHANGED");
  const project=assessed.project;
  if(project.commerceStore){
    await tx.commerceProviderRoute.deleteMany({where:{storeId:project.commerceStore.id}});
    await tx.commerceCartItem.deleteMany({where:{cart:{storeId:project.commerceStore.id}}});
  }
  const deletion=await tx.codeProject.deleteMany({where:{id:project.codeProjectId,ownerId:input.ownerId,
    title:input.expectedTitle,archivedAt:{not:null}}});
  if(deletion.count!==1)throw Error("BUILD_DELETE_CONCURRENT_CHANGE");
}
