import {inspectProjectCompatibility} from "@zoeskoul/build-preparation";
import "server-only";
import {scopeForCodeProject,type ZoeVersionChatScope} from "./zoeVersionChatScope";
import { committedPublishedSourceVersion } from "./committedPublicationSummary";

import {
  getBuildProjectCommand, type BuildAccessSnapshot,
  BUILD_PROJECT_LIFECYCLE_STATUSES,
  isBuildProjectLifecycleStatus,
  parseProjectSpecification,
  type BuildProjectDetailRecord,
  type BuildProjectMetadataRecord,
  type BuildProjectLifecycleStatus,
  type BuildProjectReadPort,
  type BuildProjectSummaryRecord,
} from "@zoeskoul/build-application";
import type { PrismaClient } from "@zoeskoul/db";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";

function lifecycleStatus(value: unknown): BuildProjectLifecycleStatus {
  if (!isBuildProjectLifecycleStatus(value)) {
    throw new Error(
      `Unknown ZoeBuild lifecycle status: ${String(value)}. Expected one of ${BUILD_PROJECT_LIFECYCLE_STATUSES.join(", ")}.`,
    );
  }
  return value;
}

function mapSummary(row: {
  id: string;
  status: unknown;
  stackId: string | null;
  codeProject: {
    id: string;
    title: string;
    description: string | null;
    language: string;
    currentVersion: number;
    updatedAt: Date;
  };
}): BuildProjectSummaryRecord {
  return {
    buildProjectId: row.id,
    codeProjectId: row.codeProject.id,
    title: row.codeProject.title,
    description: row.codeProject.description,
    status: lifecycleStatus(row.status),
    stackId: row.stackId,
    sourceVersion: row.codeProject.currentVersion,
    language: row.codeProject.language as WorkspaceStateV2["language"],
    updatedAt: row.codeProject.updatedAt.toISOString(),
  };
}

/**
 * Prisma adapter for owner-scoped Build reads.
 *
 * CodeProject.ownerId remains the ownership authority. We intentionally do not
 * inherit generic CodeProject grants here; Build collaboration gets an explicit
 * policy in a later wave instead of becoming enabled accidentally.
 */
type ReaderOptions = Readonly<{readObject?: (key:string)=>Promise<Uint8Array|null>; allowUncommitted?: true; recentLimit?: 4}>;

// Only the editor needs the selected version. Never expose raw CodeProject.meta.
export function createPrismaBuildProjectReader(client: PrismaClient,
  options: ReaderOptions & {metadataOnly:true;editorScope:true}): BuildProjectReadPort<BuildProjectMetadataRecord & {chatScope:ZoeVersionChatScope}>;
// A typed projection, not an empty workspace masquerading as a full read.
export function createPrismaBuildProjectReader(client: PrismaClient,
  options: ReaderOptions & {metadataOnly: true}): BuildProjectReadPort<BuildProjectMetadataRecord>;
export function createPrismaBuildProjectReader(client: PrismaClient,
  options?: ReaderOptions & {metadataOnly?: false}): BuildProjectReadPort;
export function createPrismaBuildProjectReader(
  client: PrismaClient,
  options?: ReaderOptions & {metadataOnly?: boolean;editorScope?:true},
): BuildProjectReadPort<BuildProjectMetadataRecord> {
  return {
    async listOwnedBuildProjects(ownerId) {
      const userId = ownerId.trim();
      if (!userId) return [];

      // Relations may be loaded by separate Prisma queries; use one consistent
      // owner-scoped snapshot so publication and activation cannot disagree.
      const rows = await client.$transaction(tx => tx.buildProject.findMany({
        where: {
          status: { not: "archived" },
          codeProject: {
            ownerId: userId,
            archivedAt: null,
          },
        },
        ...(options?.recentLimit ? {take:options.recentLimit,orderBy:[{codeProject:{lastOpenedAt:{sort:"desc" as const,nulls:"last" as const}}},{codeProject:{updatedAt:"desc" as const}},{id:"asc" as const}]} : {}),
        select: {
          id: true,
          status: true,
          stackId: true,
          hostedHostname:{select:{hostname:true}},
          hostedActivation:{select:{generation:true,deploymentId:true,activationToken:true,deployment:{select:{id:true,buildProjectId:true,sourceVersion:true,artifactHash:true,providerRef:true,provider:true,kind:true,environment:true,status:true,hostname:true}}}},
          hostedPublicationOperations:{where:{completedAt:{not:null}},orderBy:{expectedGeneration:"desc"},take:1,select:{requestedByOwnerId:true,expectedGeneration:true,action:true,targetDeploymentId:true,targetSourceVersion:true,targetArtifactHash:true,targetObjectSha256:true,activationToken:true}},
          codeProject: {
            select: {
              id: true,
              title: true,
              description: true,
              language: true,
              currentVersion: true,
              updatedAt: true,
            },
          },
        },
      }),{isolationLevel:"RepeatableRead"});

      const summaries=rows.map(row=>({...mapSummary(row),publishedSourceVersion:committedPublishedSourceVersion(row,userId)}));
      return options?.recentLimit ? summaries : summaries.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
    },

    async getOwnedBuildProject(ownerId, buildProjectId) {
      const userId = ownerId.trim();
      const projectId = buildProjectId.trim();
      if (!userId || !projectId) return null;

      const row = await client.buildProject.findFirst({
        where: {
          id: projectId,
          codeProject: {
            ownerId: userId,
            archivedAt: null,
          },
        },
        select: {
          id: true,
          status: true,
          stackId: true,
          specification: true,
          codeProject: {
            select: {
              id: true,
              title: true,
              description: true,
              language: true,
              currentVersion: true,
              updatedAt: true,
              entryPath: true,
              activePath: true,
              workspace: !options?.metadataOnly,
              ...(options?.editorScope ? {meta:true} : {}),
            },
          },
        },
      });

      if (!row) return null;

      const summary = mapSummary(row);
      const specification =
        row.specification == null
          ? null
          : parseProjectSpecification(row.specification);

      const initial = summary.sourceVersion === 0;
      if (initial && options?.allowUncommitted !== true) return null;
      const metadata: BuildProjectMetadataRecord = {
        ...summary,
        entryPath: row.codeProject.entryPath,
        activePath: row.codeProject.activePath,
        specification,
      };
      if (options?.metadataOnly) {
        // Version zero still needs the exact private initial-source authority.
        // Checking identity does not require fetching or parsing draft bytes.
        if (initial) {
          const {initialWorkspaceWhere,initialWorkspaceOperationId}=await import("./initialWorkspaceAuthority");
          const head=await client.codeProject.findFirst({where:initialWorkspaceWhere({ownerId:userId,buildProjectId:projectId,codeProjectId:summary.codeProjectId}),select:{creationRequestKey:true}});
          if (!initialWorkspaceOperationId(head?.creationRequestKey)) return null;
        }
        return options.editorScope
          ? {...metadata,chatScope:scopeForCodeProject(summary.sourceVersion,row.codeProject.meta)}
          : metadata;
      }
      const initialWorkspace = initial ? await (await import("./prismaManagedBinaryRead")).readOwnedUncommittedBuildWorkspace({client,ownerId:userId,buildProjectId:projectId}) : null;
      if (initial && !initialWorkspace) return null;
      const detail: BuildProjectDetailRecord = {
        ...metadata,
        workspace: initialWorkspace ?? await (await import("./prismaManagedBinaryRead")).readCanonicalOwnedBuildWorkspace({
          client, ownerId: userId, buildProjectId: projectId,
          sourceVersion: summary.sourceVersion, legacyWorkspace: row.codeProject.workspace,
          ...(options?.readObject ? {readObject:options.readObject} : {}),
        }),
      };

      return detail;
    },
  };
}

/** Entry point for editor navigation only. Other consumers (execution, downloads
 * and publication) keep their own immutable byte verification requirements. */
export async function readOwnedEditorProject(client:PrismaClient,access:BuildAccessSnapshot,buildProjectId:string){
  if(!access.userId)return null;
  const metadata=await getBuildProjectCommand({access,buildProjectId,
    reader:createPrismaBuildProjectReader(client,{metadataOnly:true,allowUncommitted:true,editorScope:true})});
  if(!metadata||metadata.status==="archived")return null;
  const referenceMode=process.env.ZOEBUILD_EDITOR_REFERENCE_MODE!=="0" &&
    metadata.language==="web" && metadata.stackId==="tanstack-start-v1";
  // Never retry a missing or corrupt manifest as an inline workspace.
  const editor=referenceMode && metadata.sourceVersion>0
    ? await (await import("./prismaManagedBinaryRead")).readOwnedEditorReferenceWorkspace({
        client,ownerId:access.userId,buildProjectId,sourceVersion:metadata.sourceVersion})
    : null;
  const project=editor ? {...metadata,workspace:editor.workspace}
    : await getBuildProjectCommand({access,buildProjectId,
        reader:createPrismaBuildProjectReader(client,{allowUncommitted:true})});
  if(!project||project.status==="archived"||metadata.codeProjectId!==project.codeProjectId)return null;
  const compatibility=project.stackId==="tanstack-start-v1"
    ?inspectProjectCompatibility(project.workspace,project.sourceVersion,project.stackId,editor?.references):undefined;
  return {project,compatibility,referenceMode,editorReferences:editor?.references,
    initialScope:metadata.sourceVersion===project.sourceVersion?metadata.chatScope:undefined};
}
