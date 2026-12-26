import {requireRetainedStorageCapacity} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import "server-only";
import {assertQuickSupportActor} from "./quickSupport";
import {managedBinaryWriteLane} from "./managedBinaryPrismaPolicy";
import {assertAgentCommitScope,lockAgentCommitExecution,recordAgentCommitOutcome} from "./zoeAgentCommitOutcome";
import type {ManagedSourceWriterOptions} from "./managedBinarySourceWriter";

import {
  BuildSourceConflictError,
  BuildSourceInputError,
  type BuildProjectSourceWritePort,
} from "@zoeskoul/build-application";
import {
  Prisma,
  type PrismaClient,
} from "@zoeskoul/db";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import { invalidateManagedDependenciesOnManifestEdit } from "./invalidateManagedDependenciesOnManifestEdit";

import {
  ProjectVersionConflictError,
  saveCodeProjectInTransaction,
} from "@zoeskoul/platform-server/projects/saveCodeProject";
import {
  BuildWorkspaceMutationError,
  parseBuildWorkspaceMutation,
} from "./buildWorkspaceMutation";

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

export function createPrismaBuildProjectSourceWriter(
  client: PrismaClient,
  options: ManagedSourceWriterOptions = {},
  trustedDependencyMode?: "automatic" | "explicit" | "canonical-cutover",
): BuildProjectSourceWritePort {
  return {
    async saveOwnedBuildProjectSource(input) {
      if(options.agentCommit){
        assertAgentCommitScope(options.agentCommit,{ownerId:input.ownerId,buildProjectId:input.buildProjectId,baseVersion:input.baseVersion});
        if(options.createRevision===false||trustedDependencyMode)throw new BuildSourceInputError("Agent commit requires a new source revision.");
      }
      // One managed writer, selected only by trusted server configuration.
      // No fallback after a failed managed operation.
      if (managedBinaryWriteLane(input.buildProjectId)) {
        const rehearsed = await (await import("./managedBinarySourceWriter"))
          .saveManagedBinarySource(client, input, options, trustedDependencyMode);
        if (rehearsed !== undefined) return rehearsed;
      }
      // An uncommitted workspace may only use the verified managed promotion.
      if (input.baseVersion === 0) throw new BuildSourceInputError("Initial source requires verified managed promotion.");
      if (options.verifiedManagedVariants !== undefined || options.retainedBinaryBase) {
        throw new BuildSourceInputError("Managed catalog selection cannot fall back to inline source storage.");
      }
      return client.$transaction(async (tx) => {
        if(options.supportActor){if(options.supportActor.targetId&&options.supportActor.targetId!==input.ownerId)throw Error("SUPPORT_ACCESS_DENIED");await assertQuickSupportActor(tx,options.supportActor);}
        const userId = input.ownerId.trim();
        const buildProjectId = input.buildProjectId.trim();
        if (!userId || !buildProjectId) return null;
        if(options.agentCommit)await lockAgentCommitExecution(tx,options.agentCommit);

        const buildProject = await tx.buildProject.findFirst({
          where: {
            id: buildProjectId,
            status: { not: "archived" },
            codeProject: {
              ownerId: userId,
              archivedAt: null,
            },
          },
          select: {
            id: true,
            codeProject: {
              select: {
                id: true,
                title: true,
                description: true,
                language: true,
                visibility: true,
                shareToken: true,
                scopeKind: true,
                subjectId: true,
                moduleId: true,
                assignmentId: true,
                scopeKey: true,
                settings: true,
                meta: true,
                workspace: true,
                currentVersion: true,
              },
            },
          },
        });

        if (!buildProject) return null;
        // A disabled or unselected managed writer MUST NOT fall back to the
        // legacy path for a head already committed with externalized bytes.
        const history = await tx.codeProjectRevision.findUnique({
          where: {projectId_version: {projectId: buildProject.codeProject.id,
            version: buildProject.codeProject.currentVersion}}, select: {meta: true},
        });
        if (history?.meta && typeof history.meta === "object" &&
            Object.prototype.hasOwnProperty.call(history.meta, "managedBinaryRevisionDigest")) {
          throw new BuildSourceInputError("Managed project writes are disabled. Existing source is unchanged.");
        }

        const parsed = parseBuildWorkspaceMutation(input.workspace);
        if(options.agentCommit?.standalonePromotion)(await import("./standaloneVerifiedSourcePromotion")).assertStandalonePromotionWorkspace(options.agentCommit,parsed);
        // User-authored package changes must not keep the OLD signed lock.
        // Automatic bootstrap writes and historical restore are independent.
        const workspace = !options.agentCommit?.standalonePromotion && options.createRevision !== false &&
          input.clientInstanceId !== "zoebuild-lock-bootstrap"
          ? invalidateManagedDependenciesOnManifestEdit(
              parseBuildWorkspaceMutation(buildProject.codeProject.workspace), parsed)
          : parsed;
        if (workspace.language !== buildProject.codeProject.language) {
          throw new BuildWorkspaceMutationError([
            "Workspace language cannot change during a ZoeBuild source save.",
          ]);
        }

        const entryPath = pathOf(workspace.nodes, workspace.entryFileId);
        const activePath = pathOf(workspace.nodes, workspace.activeFileId);

        try {
          const saved = await saveCodeProjectInTransaction(tx, {
            projectId: buildProject.codeProject.id,
            ownerId: userId,
            title: buildProject.codeProject.title,
            description: buildProject.codeProject.description,
            language: buildProject.codeProject.language,
            workspace: toPrismaJson(workspace),
            settings:
              (buildProject.codeProject.settings ??
                null) as Prisma.InputJsonValue | null,
            meta:
              (buildProject.codeProject.meta ??
                null) as Prisma.InputJsonValue | null,
            entryPath,
            activePath,
            visibility: buildProject.codeProject.visibility,
            shareToken: buildProject.codeProject.shareToken,
            scope: {
              kind: buildProject.codeProject.scopeKind,
              subjectId: buildProject.codeProject.subjectId,
              moduleId: buildProject.codeProject.moduleId,
              assignmentId: buildProject.codeProject.assignmentId,
              scopeKey: buildProject.codeProject.scopeKey,
            },
            createRevision: options.createRevision ?? true,
            revisionNote: options.supportActor ? "Admin support: "+options.supportActor.reason : "ZoeBuild source save",
            createdById: options.supportActor?.userId ?? userId,
            baseVersion: input.baseVersion,
            clientInstanceId: input.clientInstanceId ?? null,
            clientDraftUpdatedAt: input.clientDraftUpdatedAt ?? null,
          });

          if(options.sourceVerification){
            const proof=options.sourceVerification;
            if(!saved.workspaceChanged||saved.version!==proof.baseVersion+1)throw Error("SOURCE_VERIFICATION_REVISION_CONFLICT");
            const rows=await tx.$executeRaw`UPDATE "CodeProjectRevision" SET meta=jsonb_set(
              CASE WHEN jsonb_typeof(meta)='object' THEN meta ELSE '{}'::jsonb END,
              '{zoeSourceVerification}',${JSON.stringify(proof)}::jsonb)
              WHERE "projectId"=${buildProject.codeProject.id} AND version=${saved.version}
              AND (meta IS NULL OR jsonb_typeof(meta) IN ('object','null'))`;
            if(rows!==1)throw Error("SOURCE_VERIFICATION_REVISION_CONFLICT");
          }
          if(saved.workspaceChanged)await requireRetainedStorageCapacity(tx,userId);
          if(options.agentCommit)await recordAgentCommitOutcome(tx,options.agentCommit,saved.version);
          return {
            sourceVersion: saved.version,
            changed: saved.changed,
            workspaceChanged: saved.workspaceChanged,
            updatedAt: saved.project.updatedAt.toISOString(),
          };
        } catch (error) {
          if (error instanceof ProjectVersionConflictError) {
            throw new BuildSourceConflictError({
              serverVersion: error.serverVersion,
              serverUpdatedAt: error.serverUpdatedAt.toISOString(),
              title: error.title,
            });
          }
          throw error;
        }
      });
    },
  };
}
