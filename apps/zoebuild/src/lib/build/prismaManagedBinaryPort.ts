import "server-only";
import {assertQuickSupportActor,type QuickSupportActor} from "./quickSupport";

/**
 * AI4B4E2C: ZoeBuild-only durable data-layer adapter for the managed binary
 * revision boundary. Used by the managed-binary source writer and trusted
 * import flows through owner-scoped compare-and-swap commits.
 *
 * This transaction is for *already verified* stripped workspaces. It does not
 * authenticate a browser, upload files, or return R2 keys to the client.
 * Every active consumer MUST hydrate the saved source before use.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type PrismaClient } from "@zoeskoul/db";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import {
  ManagedBinaryRevisionError,
  validateManagedBinaryRevision,
  type ManagedBinaryRevision,
  type ManagedBinaryScope,
} from "./managedBinaryRevision";
import type { ManagedBinaryAtomicSourcePort } from "./managedBinaryCommit";
import type { ManagedBinaryStoredSnapshot } from "./managedBinaryWorkspace";
import {generalManagedProjectEligible} from "./managedBinaryPrismaPolicy";
import {readManagedOriginalAuthorityInTransaction} from "./managedOriginalAuthorityInTransaction";
import {requireRetainedStorageCapacity} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {registerManagedCatalogEntries} from "./managedCatalogProjection";
import {managedVariantIdentity,assertManagedVariantCatalog,assertManagedVariantPins} from "./managedBinaryVariantPins";
import {assertAgentCommitScope,lockAgentCommitExecution,recordAgentCommitOutcome,type ZoeAgentCommitScope} from "./zoeAgentCommitOutcome";
import {initialOperationAuthorized,initialWorkspaceWhere} from "./initialWorkspaceAuthority";
import {activeSavedHistoryVersion} from "./activeSavedHistoryVersion";
import type {ManagedImageReplacementPromotion} from "./managedImageReplacementPromotion";
import {readManagedBinaryRevisionInTransaction} from "./readManagedBinaryRevisionInTransaction";
import {initialGeneratedProjectTitle} from "./initialGeneratedProjectTitle";
import {isLegacyManagedBinaryRevisionDigest,managedBinaryRevisionDigestMetadata,matchesManagedBinaryRevisionDigest} from "./managedBinaryRevisionDigest";

// This is still an immutable source revision, not a user-visible saved version.
export const MANAGED_DEPENDENCY_PREPARATION_NOTE = "ZoeBuild internal managed dependency preparation";
export const MANAGED_HISTORY_RESTORE_NOTE = "ZoeBuild internal managed history restore";
export const MANAGED_INTERNAL_HISTORY_NOTES = [MANAGED_DEPENDENCY_PREPARATION_NOTE, MANAGED_HISTORY_RESTORE_NOTE];
export function isManagedInternalHistoryNote(note: string | null): boolean {
  return note !== null && MANAGED_INTERNAL_HISTORY_NOTES.includes(note);
}

function fail(code: string): never { throw new ManagedBinaryRevisionError(code); }
function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function assertStrippedWorkspace(
  snapshot: ManagedBinaryStoredSnapshot<WorkspaceStateV2>,
  revision: ManagedBinaryRevision,
  expectedVersion: number,
): WorkspaceStateV2 {
  if (snapshot.format !== "zoebuild-r2-binary-snapshot-v1" ||
      snapshot.sourceVersion !== expectedVersion ||
      !snapshot.workspace || !Array.isArray(snapshot.workspace.nodes)) {
    return fail("MANAGED_DB_SNAPSHOT_INVALID");
  }
  const workspace = snapshot.workspace;
  const byId = new Map(workspace.nodes.map(node => [node.id, node]));
  for (const binding of revision.bindings) {
    const node = byId.get(binding.nodeId);
    if (!node || node.kind !== "file" || node.binary !== undefined ||
        pathOf(workspace.nodes, node.id) !== binding.path) {
      return fail("MANAGED_DB_SNAPSHOT_BINDING_MISMATCH");
    }
  }
  if (!pathOf(workspace.nodes, workspace.entryFileId) ||
      !pathOf(workspace.nodes, workspace.activeFileId)) {
    return fail("MANAGED_DB_SNAPSHOT_ENTRY_INVALID");
  }
  return workspace;
}

/**
 * CAS update, source-history insert, private manifest insert, intent-state
 * finalization all occur in ONE Prisma transaction. The object bytes were
 * already uploaded privately and durably journaled by the staging adapter.
 */
type ManagedBinaryPortOptions = Readonly<{internalDependencyPreparation?:boolean; historicalRestoreVersion?:number;general?:boolean;allowCatalogVariants?:boolean;agentCommit?:ZoeAgentCommitScope;sourceVerification?:import("./zoeVerifiedCandidateEvidence").SourceVerificationRecord;imageReplacement?:ManagedImageReplacementPromotion;supportActor?:QuickSupportActor}>;
/** Same CAS writer for a standalone source save and a caller-owned Serializable
 * catalog transaction. No nested transaction, no second source implementation. */
export async function commitManagedBinaryRevisionInTransaction(tx:Prisma.TransactionClient,prepared:Parameters<ManagedBinaryAtomicSourcePort<WorkspaceStateV2>["commitOwnedRevision"]>[0],options:ManagedBinaryPortOptions={}):ReturnType<ManagedBinaryAtomicSourcePort<WorkspaceStateV2>["commitOwnedRevision"]> {
      const scope = prepared.scope;
      const revision = validateManagedBinaryRevision(
        prepared.revision, scope, prepared.sourceVersion,
      );
      const initialPromotion = prepared.expectedBaseVersion === 0;
      if (!Number.isSafeInteger(prepared.expectedBaseVersion) ||
          prepared.expectedBaseVersion < 0 ||
          (initialPromotion && (!(options.agentCommit?.standalonePromotion||options.agentCommit?.initialWorkerPromotion) || !options.agentCommit.executionId ||
            options.internalDependencyPreparation || options.historicalRestoreVersion !== undefined)) ||
          prepared.sourceVersion !== prepared.expectedBaseVersion + 1) {
        return fail("MANAGED_DB_CAS_VERSION_INVALID");
      }
      if(options.agentCommit){
        assertAgentCommitScope(options.agentCommit,{...scope,baseVersion:prepared.expectedBaseVersion});
        if(options.internalDependencyPreparation||options.historicalRestoreVersion!==undefined)return fail("MANAGED_DB_CAS_VERSION_INVALID");
      }
      if(options.imageReplacement && (initialPromotion||options.internalDependencyPreparation||options.historicalRestoreVersion!==undefined||!options.general||!options.allowCatalogVariants||options.agentCommit?.standalonePromotion||options.agentCommit?.initialWorkerPromotion))return fail("MANAGED_REPLACEMENT_PROMOTION_INVALID");
      const workspace = assertStrippedWorkspace(prepared.snapshot, revision, prepared.sourceVersion);
        const delegated=options.imageReplacement?.execution?.record.supportSessionHash;
        const supportActor=delegated?await (await import("./quickSupport")).readDurableSupportActor(tx,scope.ownerId,delegated):options.supportActor;
        if(delegated&&!supportActor)throw Error("SUPPORT_ACCESS_DENIED");
        if(!delegated&&supportActor){if(supportActor.targetId&&supportActor.targetId!==scope.ownerId)throw Error("SUPPORT_ACCESS_DENIED");await assertQuickSupportActor(tx,supportActor);}
        if(options.agentCommit)await lockAgentCommitExecution(tx,options.agentCommit);
        if(options.imageReplacement?.execution){
          const {assertImageReplacementAdmission,assertImageReplacementExecution}=await import("./managedImageReplacementJournal");
          assertImageReplacementAdmission(options.imageReplacement,scope,prepared.expectedBaseVersion,options.imageReplacement.execution);
          await assertImageReplacementExecution(tx,scope,options.imageReplacement.execution);
        }
        const project = await tx.buildProject.findFirst({
          where: {id: scope.buildProjectId, status: {not: "archived"},
            codeProject: {ownerId: scope.ownerId, archivedAt: null}},
          select: {id: true, stackId: true, codeProject: {select: {
            id: true, ownerId: true, currentVersion: true, language: true, title: true,
            settings: true, meta: true, updatedAt: true, visibility:true, shareToken:true,
          }}},
        });
        if (!project) return fail("MANAGED_DB_PROJECT_NOT_FOUND");
        if (options.general && !generalManagedProjectEligible(project)) return fail("MANAGED_DB_PROJECT_SCOPE_INVALID");
        if (project.codeProject.currentVersion !== prepared.expectedBaseVersion) {
          return {kind: "conflict" as const};
        }
        if(options.agentCommit?.sourceWarning && await tx.buildResource.findFirst({where:{buildProjectId:scope.buildProjectId,type:"database",status:{not:"deleted"}},select:{id:true}})) {
          return fail("MANAGED_DB_SOURCE_ONLY_RESOURCE_CONFLICT");
        }
        if (initialPromotion) {
          // The same verified transaction locks execution/evidence above. Do not
          // invent or overwrite an existing saved revision for this first commit.
          const initial = await tx.codeProject.findFirst({where:initialWorkspaceWhere({...scope,codeProjectId:project.codeProject.id}),
            select:{creationRequestKey:true}});
          if (!initial || !options.agentCommit || !await initialOperationAuthorized(tx,{...scope,operationId:options.agentCommit.operationId},initial.creationRequestKey))
            return fail("MANAGED_DB_INITIAL_PROMOTION_SCOPE_INVALID");
        }
        if (workspace.language !== project.codeProject.language) {
          return fail("MANAGED_DB_LANGUAGE_MISMATCH");
        }
        const variants = revision.bindings.filter(item=>item.variant !== undefined);
        if (variants.length && (!options.allowCatalogVariants || !generalManagedProjectEligible(project))) {
          return fail("MANAGED_DB_VARIANT_COMMIT_NOT_ENABLED");
        }
        const {newIds,missingCatalogIds} = await readManagedOriginalAuthorityInTransaction(tx,revision,"commit",
          options.allowCatalogVariants===true&&generalManagedProjectEligible(project));
        const catalogRows = variants.length ? await tx.buildMediaVariant.findMany({where:{
          ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,
          identity:{in:[...new Set(variants.map(managedVariantIdentity))]},
          source:{visibility:"private",state:"ready"},
        }}) : [];
        const pins = assertManagedVariantCatalog(revision, catalogRows);
        if(options.imageReplacement){
          const prior=await tx.buildManagedBinaryRevision.findUnique({where:{buildProjectId_sourceVersion:{buildProjectId:scope.buildProjectId,sourceVersion:prepared.expectedBaseVersion}}});
          const previous=await tx.codeProjectRevision.findUnique({where:{projectId_version:{projectId:project.codeProject.id,version:prepared.expectedBaseVersion}},select:{snapshot:true,meta:true}});
          const head=await tx.codeProject.findFirst({where:{id:project.codeProject.id,ownerId:scope.ownerId,archivedAt:null,currentVersion:prepared.expectedBaseVersion},select:{workspace:true}});
          if(!head)return fail("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED");
          if(prior?.ownerId!==scope.ownerId||!previous||!isDeepStrictEqual(previous.snapshot,head.workspace)||!Object.hasOwn(record(previous.meta),"managedBinaryRevisionDigest"))return fail("MANAGED_REPLACEMENT_MANIFEST_INTEGRITY_FAILED");
          const previousRevision=validateManagedBinaryRevision(prior.manifest as unknown as ManagedBinaryRevision,scope,prepared.expectedBaseVersion);
          if(!matchesManagedBinaryRevisionDigest(previous.meta,previousRevision)){
            // A mixed legacy save can contain freshly constructed bindings and
            // bindings retained from the prior JSONB revision. Read that exact
            // predecessor only when needed; never guess or repair its digest.
            let preceding:ManagedBinaryRevision|undefined;
            if(isLegacyManagedBinaryRevisionDigest(previous.meta)&&prepared.expectedBaseVersion>1){
              const older=await tx.buildManagedBinaryRevision.findUnique({where:{buildProjectId_sourceVersion:{buildProjectId:scope.buildProjectId,sourceVersion:prepared.expectedBaseVersion-1}}});
              if(older?.ownerId===scope.ownerId)preceding=validateManagedBinaryRevision(older.manifest as unknown as ManagedBinaryRevision,scope,prepared.expectedBaseVersion-1);
            }
            if(!matchesManagedBinaryRevisionDigest(previous.meta,previousRevision,preceding))return fail("MANAGED_REPLACEMENT_MANIFEST_INTEGRITY_FAILED");
          }
          const previousPins=await tx.buildManagedBinaryVariantPin.findMany({where:{...scope,sourceVersion:prepared.expectedBaseVersion}});
          assertManagedVariantPins(previousRevision,previousPins);
          const {assertManagedImageReplacementDelta}=await import("./managedImageReplacementPromotion");
          assertManagedImageReplacementDelta({scope,baseVersion:prepared.expectedBaseVersion,previous:previousRevision,next:revision,before:previous.snapshot as unknown as WorkspaceStateV2,after:workspace,promotion:options.imageReplacement});
          if(newIds.length)return fail("MANAGED_REPLACEMENT_PROMOTION_DELTA_INVALID");
        }

        let preparedMeta: Prisma.InputJsonValue | undefined;
        const restoreVersion = options.historicalRestoreVersion;
        if (restoreVersion !== undefined) {
          if (options.internalDependencyPreparation || project.stackId !== "tanstack-start-v1" ||
              project.codeProject.visibility !== "private" || project.codeProject.shareToken !== null ||
              !Number.isSafeInteger(restoreVersion) || restoreVersion < 1 ||
              restoreVersion >= prepared.expectedBaseVersion || newIds.length ||
              activeSavedHistoryVersion(prepared.expectedBaseVersion, project.codeProject.meta) === restoreVersion) {
            return fail("MANAGED_HISTORY_RESTORE_INVALID");
          }
          const running = await tx.buildRun.count({where:{buildProjectId:scope.buildProjectId,status:{in:["queued","running"]}}});
          if (running) return fail("MANAGED_HISTORY_ACTIVE_OPERATION");
          const target = await tx.codeProjectRevision.findUnique({where:{projectId_version:{
            projectId:project.codeProject.id, version:restoreVersion}},select:{snapshot:true,settings:true,meta:true,note:true}});
          const manifest = await tx.buildManagedBinaryRevision.findUnique({where:{buildProjectId_sourceVersion:{
            buildProjectId:scope.buildProjectId,sourceVersion:restoreVersion}}});
          const currentManifest = await tx.buildManagedBinaryRevision.findUnique({where:{buildProjectId_sourceVersion:{
            buildProjectId:scope.buildProjectId,sourceVersion:prepared.expectedBaseVersion}}});
          if (!target || !manifest || manifest.ownerId !== scope.ownerId || currentManifest?.ownerId !== scope.ownerId ||
              isManagedInternalHistoryNote(target.note) ||
              !Object.prototype.hasOwnProperty.call(record(target.meta),"managedBinaryRevisionDigest") ||
              !isDeepStrictEqual(target.settings,project.codeProject.settings) ||
              !isDeepStrictEqual(target.snapshot,workspace)) {
            return fail("MANAGED_HISTORY_RESTORE_TARGET_CHANGED");
          }
          const historical=validateManagedBinaryRevision(manifest.manifest as unknown as ManagedBinaryRevision,scope,restoreVersion);
          if (!isDeepStrictEqual(historical.bindings,revision.bindings)) return fail("MANAGED_HISTORY_RESTORE_BINDINGS_CHANGED");
          preparedMeta=json({...record(project.codeProject.meta),lastMutation:"history-restore",
            restoredFromVersion:restoreVersion,restoredSnapshotVersion:prepared.sourceVersion,
            activeHistoryVersion:restoreVersion,activeHistorySourceVersion:prepared.sourceVersion});
        }
        if (options.internalDependencyPreparation) {
          if (pins.length) return fail("MANAGED_DB_VARIANT_PREPARATION_NOT_ENABLED");
          // An internal preparation only runs on an already-managed source head
          // and always retains the existing visible history selection.
          const selected = activeSavedHistoryVersion(prepared.expectedBaseVersion, project.codeProject.meta);
          const visible = await tx.codeProjectRevision.findUnique({where: {projectId_version: {
            projectId: project.codeProject.id, version: selected}}, select: {note:true}});
          const priorManifest = await tx.buildManagedBinaryRevision.findUnique({where: {buildProjectId_sourceVersion: {
            buildProjectId: scope.buildProjectId, sourceVersion: prepared.expectedBaseVersion}}, select: {ownerId:true}});
          if (!visible || isManagedInternalHistoryNote(visible.note) || priorManifest?.ownerId !== scope.ownerId || newIds.length) {
            return fail("MANAGED_DEPENDENCY_PREPARATION_BASE_INVALID");
          }
          preparedMeta = json({...record(project.codeProject.meta), activeHistoryVersion: selected,
            activeHistorySourceVersion: prepared.sourceVersion});
        }
        const entryPath = pathOf(workspace.nodes, workspace.entryFileId);
        const activePath = pathOf(workspace.nodes, workspace.activeFileId);
        const workspaceHash = digest({
          language: project.codeProject.language,
          entryPath,
          activePath,
          workspace,
          settings: project.codeProject.settings ?? null,
        });
        // The verified source identity may replace only the initial placeholder.
        // Keep the metadata write in the same owner/version-fenced transaction.
        const site = initialPromotion && project.codeProject.title === "New project"
          ? workspace.nodes.find(node => node.kind === "file" && !node.binary && pathOf(workspace.nodes, node.id) === "src/data/site.ts")
          : undefined;
        const title = initialGeneratedProjectTitle({baseVersion:prepared.expectedBaseVersion,
          currentTitle:project.codeProject.title, siteSource:site?.kind === "file" ? site.content : undefined});
        // Even a pure image replacement changes the revision's manifest, so
        // increment sourceVersion without depending on stripped-JSON equality.
        const updated = await tx.codeProject.updateMany({
          where: {id: project.codeProject.id, ownerId: scope.ownerId,
            archivedAt: null, currentVersion: prepared.expectedBaseVersion,
            ...(title === undefined ? {} : {title: project.codeProject.title})},
          data: {currentVersion: prepared.sourceVersion,
            ...(title === undefined ? {} : {title}),
            workspace: json(workspace), workspaceHash,
            entryPath, activePath, lastOpenedAt: new Date(),
            ...(preparedMeta === undefined ? {} : {meta: preparedMeta})},
        });
        if (updated.count !== 1) return {kind: "conflict" as const};
        await tx.codeProjectRevision.create({data: {
          projectId: project.codeProject.id,
          version: prepared.sourceVersion,
          workspaceHash,
          snapshot: json(workspace),
          settings: project.codeProject.settings ?? Prisma.JsonNull,
          note: supportActor ? "Admin support: "+supportActor.reason : initialPromotion ? (options.agentCommit?.sourceWarning?"ZoeBuild first saved application (unverified)":"ZoeBuild first verified application") : restoreVersion !== undefined ? MANAGED_HISTORY_RESTORE_NOTE : options.internalDependencyPreparation ? MANAGED_DEPENDENCY_PREPARATION_NOTE : "ZoeBuild managed R2 source save",
          meta: json({
            ...record(project.codeProject.meta),
            baseVersion: prepared.expectedBaseVersion,
            ...managedBinaryRevisionDigestMetadata(revision),
            ...(options.agentCommit?.sourceWarning?{zoeSourceSaveWarning:{baseVersion:prepared.expectedBaseVersion,warning:options.agentCommit.sourceWarning}}:{}),
            ...(options.sourceVerification?{zoeSourceVerification:options.sourceVerification}:{}),
            ...(options.imageReplacement?{managedImageReplacement:{operationId:options.imageReplacement.operationId,sourceAssetId:options.imageReplacement.source.id,replacementAssetId:options.imageReplacement.replacement.id,
              ...(options.imageReplacement.verificationScope?{verificationScope:options.imageReplacement.verificationScope}:{})}}:{}),
          }),
          createdById: supportActor?.userId ?? scope.ownerId,
        }});
        await tx.buildManagedBinaryRevision.create({data: {
          buildProjectId: scope.buildProjectId,
          sourceVersion: prepared.sourceVersion,
          ownerId: scope.ownerId,
          manifest: json(revision),
        }});
        if (pins.length) {
          const inserted = await tx.buildManagedBinaryVariantPin.createMany({data:[...pins]});
          if (inserted.count !== pins.length) return fail("MANAGED_DB_VARIANT_PIN_CONFLICT");
        }
        for (const assetId of newIds) {
          const marked = await tx.buildManagedBinaryUploadIntent.updateMany({
            where: {assetId, ownerId: scope.ownerId, buildProjectId: scope.buildProjectId,
              plannedBaseVersion: prepared.expectedBaseVersion, state: "uploaded"},
            data: {state: "committed"},
          });
          if (marked.count !== 1) return fail("MANAGED_DB_ASSET_INTENT_CONFLICT");
        }
        if(options.imageReplacement){
          const {promoteManagedImageOrganization}=await import("./managedImageReplacementOrganization");
          await promoteManagedImageOrganization(tx,scope,options.imageReplacement,prepared.expectedBaseVersion);
          if(options.imageReplacement.execution){
            const {finishImageReplacementInTransaction}=await import("./managedImageReplacementJournal");
            await finishImageReplacementInTransaction(tx,scope,options.imageReplacement.execution,options.imageReplacement.verificationScope);
          }
        }
        if(missingCatalogIds)await registerManagedCatalogEntries(tx,revision,missingCatalogIds);
        await requireRetainedStorageCapacity(tx,scope.ownerId);
        if(options.agentCommit)await recordAgentCommitOutcome(tx,options.agentCommit,prepared.sourceVersion);
        return {kind: "committed" as const, sourceVersion: prepared.sourceVersion};

}
export function createPrismaManagedBinaryPort(client:PrismaClient,options:ManagedBinaryPortOptions={}):ManagedBinaryAtomicSourcePort<WorkspaceStateV2> {
  return {
    async commitOwnedRevision(prepared) {
      return client.$transaction(tx=>commitManagedBinaryRevisionInTransaction(tx,prepared,options),{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    },
    async readOwnedRevision(input) {
      return client.$transaction(tx=>readManagedBinaryRevisionInTransaction(tx,input),{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    },
  };
}
