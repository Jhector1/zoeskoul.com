import {isWorkingPreviewCursor} from "@zoeskoul/build-executor-contracts";
import "server-only";
import {hasReactCommerceCapability} from "./reactCommerceCapability";
import {boundShopifyPreviewRouting} from "@/lib/commerce/shopifyBoundPreviewRouting";

import {
  BuildAccessError,
  assertAuthenticatedBuildUser,
  parseProjectSpecification,
  getBuildProjectCommand,
  type BuildProjectMetadataRecord,
  type BuildProjectReadPort,
} from "@zoeskoul/build-application";
import {
  BuildPreparationError,
  createRegisteredProductionBuildJob,
  prepareRegisteredBuildArtifactPlan,
} from "@zoeskoul/build-preparation";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { prisma } from "@zoeskoul/platform-server/prisma";

import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import {
  BuildWorkspaceMutationError,
  parseBuildWorkspaceMutation,
} from "@/lib/build/buildWorkspaceMutation";
import { previewWorkspaceMatchesSavedSource } from "@/lib/build/previewSourceIdentity";

export class ReactPreviewRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ReactPreviewRequestError";
  }
}

export function parseReactPreviewId(value: unknown) {
  const previewId = typeof value === "string" ? value.trim() : "";
  if (!/^preview_[0-9a-f-]{36}$/i.test(previewId)) {
    throw new ReactPreviewRequestError(
      "BUILD_PREVIEW_INVALID",
      "Invalid preview id.",
      400,
    );
  }
  return previewId;
}

type OwnedPreviewInput = Readonly<{
  access: Parameters<typeof getBuildProjectCommand>[0]["access"];
  buildProjectId: string;
}>;

export async function requireOwnedReactPreviewProject(args:OwnedPreviewInput,readObject?: (key:string)=>Promise<Uint8Array|null>) {
  return requireOwnedPreviewProject(args,createPrismaBuildProjectReader(prisma,readObject?{readObject}:undefined));
}

async function requireOwnedPreviewProject<T extends BuildProjectMetadataRecord>(args:OwnedPreviewInput,reader:BuildProjectReadPort<T>) {
  let project;
  try {
    project = await getBuildProjectCommand({
      access: args.access,
      buildProjectId: args.buildProjectId,
      reader,
    });
  } catch (error) {
    if (error instanceof BuildAccessError) {
      throw new ReactPreviewRequestError(
        error.code,
        error.message,
        error.code === "BUILD_AUTH_REQUIRED" ? 401 : 403,
      );
    }
    throw error;
  }

  if (!project) {
    throw new ReactPreviewRequestError(
      "BUILD_PROJECT_NOT_FOUND",
      "Project not found.",
      404,
    );
  }

  const specification =
    project.specification;

  if (
    project.stackId !== "tanstack-start-v1" ||
    !specification ||
    specification.stackId !== "tanstack-start-v1"
  ) {
    throw new ReactPreviewRequestError(
      "BUILD_PREVIEW_UNSUPPORTED",
      "Trusted live preview requires a registered TanStack Start project.",
      409,
    );
  }

  return {
    ...project,
    specification,
  };
}

/** Current owner/stack/revision fence for control and data-plane reads.
 * Never select workspace, history snapshots or managed binary bytes. No cached
 * authorization: callers re-run this check after upstream reads as needed. */
export async function requireOwnedReactPreviewHead(args: Parameters<typeof requireOwnedReactPreviewProject>[0]&Readonly<{shopifyPreview?:true;revokeOnly?:true;working?:{previewId:string;cursor:number;floor?:boolean}}>): Promise<{sourceVersion:number;commerceEnabled:boolean}> {
  let ownerId: string;
  try { ownerId = assertAuthenticatedBuildUser(args.access); }
  catch (error) {
    if (error instanceof BuildAccessError)
      throw new ReactPreviewRequestError(error.code,error.message,error.code === "BUILD_AUTH_REQUIRED" ? 401 : 403);
    throw error;
  }
  const projectId = typeof args.buildProjectId === "string" ? args.buildProjectId.trim() : "";
  if (!projectId) throw new ReactPreviewRequestError("BUILD_PROJECT_NOT_FOUND","Project not found.",404);
  const row = await prisma.buildProject.findFirst({where:{id:projectId,status:{not:"archived"},
    codeProject:{ownerId,archivedAt:null}},select:{stackId:true,specification:true,
    codeProject:{select:{currentVersion:true}}}});
  if (!row) throw new ReactPreviewRequestError("BUILD_PROJECT_NOT_FOUND","Project not found.",404);
  const specification = row.specification == null ? null : parseProjectSpecification(row.specification);
  if (row.stackId !== "tanstack-start-v1" || specification?.stackId !== "tanstack-start-v1")
    throw new ReactPreviewRequestError("BUILD_PREVIEW_UNSUPPORTED","Trusted live preview requires a registered TanStack Start project.",409);
  if(args.working){
    const {previewId,cursor,floor}=args.working;
    const {workingLeaseHead}=await import("./zoeWorkingPreview");
    const sourceVersion=await workingLeaseHead({userId:ownerId,buildProjectId:projectId},previewId,cursor,floor);
    return {sourceVersion,commerceEnabled:false};
  }
  const sourceVersion=row.codeProject.currentVersion;
  if(args.revokeOnly&&sourceVersion===0)return {sourceVersion,commerceEnabled:false};
  if (!Number.isSafeInteger(sourceVersion) || sourceVersion<1)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Preview source is stale.",409);
  return {sourceVersion,commerceEnabled:hasReactCommerceCapability({stackId:row.stackId,specification}) || (args.shopifyPreview===true && await boundShopifyPreviewRouting(prisma,projectId))};
}

export async function createOwnedReactPreviewBuildRequest(args: Readonly<{
  access: Parameters<typeof getBuildProjectCommand>[0]["access"];
  buildProjectId: string;
  sourceVersion: unknown;
  workspace: unknown;
}>) {
  const project = await requireOwnedReactPreviewProject({
    access: args.access,
    buildProjectId: args.buildProjectId,
  });

  if (
    !Number.isSafeInteger(args.sourceVersion) ||
    Number(args.sourceVersion) !== project.sourceVersion
  ) {
    throw new ReactPreviewRequestError(
      "BUILD_PREVIEW_SOURCE_CONFLICT",
      `Preview source is stale. Reload source v${project.sourceVersion}.`,
      409,
    );
  }

  let workspace: WorkspaceStateV2;
  try {
    workspace = parseBuildWorkspaceMutation(args.workspace);
  } catch (error) {
    if (error instanceof BuildWorkspaceMutationError) {
      throw new ReactPreviewRequestError(
        error.code,
        "Invalid preview workspace.",
        400,
      );
    }
    throw error;
  }

  const savedWorkspace = parseBuildWorkspaceMutation(project.workspace);
  if (!previewWorkspaceMatchesSavedSource(savedWorkspace,workspace)) {
    throw new ReactPreviewRequestError(
      "BUILD_PREVIEW_SOURCE_CONFLICT",
      `Preview source bytes do not match saved source v${project.sourceVersion}.`,
      409,
    );
  }

  let previewPlan;
  try {
    previewPlan = prepareRegisteredBuildArtifactPlan({
      buildProjectId: project.buildProjectId,
      specification: project.specification,
      workspace,
      sourceVersion: project.sourceVersion,
    });
  } catch (error) {
    if (error instanceof BuildPreparationError) {
      throw new ReactPreviewRequestError(error.code, error.message, 409);
    }
    throw error;
  }

  if (previewPlan.dependencyLock.state === "bootstrap-required") {
    throw new ReactPreviewRequestError(
      "BUILD_DEPENDENCY_LOCK_INVALID",
      "TanStack preview requires one-time trusted dependency preparation.",
      409,
    );
  }

  try {
    return createRegisteredProductionBuildJob({
      buildProjectId: project.buildProjectId,
      specification: project.specification,
      workspace,
      sourceVersion: project.sourceVersion,
    });
  } catch (error) {
    if (error instanceof BuildPreparationError) {
      throw new ReactPreviewRequestError(error.code, error.message, 409);
    }
    throw error;
  }
}

/** Phase 4A: server-side construction of an authoritative saved preview revision.
 *
 * Unlike the browser-start contract, callers MUST NOT provide workspace bytes.
 * This method re-reads the owned project and consumes ONLY its persisted source.
 * A future Runner update authority must call it again AFTER a workspace write
 * to reject a superseded DB revision before publishing a development lease.
 *
 * IMPORTANT: this is only an authority primitive; it does not create a
 * development lease, expose an update route, or authorize HMR transport.
 */
async function prepareOwnedSavedPreviewSource(args: Readonly<{
  access: Parameters<typeof getBuildProjectCommand>[0]["access"];
  buildProjectId: string;
  sourceVersion: unknown;
}>, readObject?: (key:string)=>Promise<Uint8Array|null>) {
  const project = await requireOwnedReactPreviewProject({
    access: args.access,
    buildProjectId: args.buildProjectId,
  },readObject);

  if (
    !Number.isSafeInteger(args.sourceVersion) ||
    args.sourceVersion !== project.sourceVersion
  ) {
    throw new ReactPreviewRequestError(
      "BUILD_PREVIEW_SOURCE_CONFLICT",
      `Preview source is stale. Reload source v${project.sourceVersion}.`,
      409,
    );
  }

  // A saved source is still data, not trusted executable code. Parse the
  // persisted workspace with the same bounded workspace validator as start.
  let workspace: WorkspaceStateV2;
  try {
    workspace = parseBuildWorkspaceMutation(project.workspace);
  } catch {
    throw new ReactPreviewRequestError(
      "BUILD_PREVIEW_SOURCE_CONFLICT",
      "Saved preview workspace is invalid.",
      409,
    );
  }

  let previewPlan;
  try {
    previewPlan = prepareRegisteredBuildArtifactPlan({
      buildProjectId: project.buildProjectId,
      specification: project.specification,
      workspace,
      sourceVersion: project.sourceVersion,
    });
  } catch (error) {
    if (error instanceof BuildPreparationError) {
      throw new ReactPreviewRequestError(error.code, error.message, 409);
    }
    throw error;
  }

  if (previewPlan.dependencyLock.state === "bootstrap-required") {
    throw new ReactPreviewRequestError(
      "BUILD_DEPENDENCY_LOCK_INVALID",
      "TanStack preview requires one-time trusted dependency preparation.",
      409,
    );
  }

  return {
    buildProjectId: project.buildProjectId,
    specification: project.specification,
    workspace,
    sourceVersion: project.sourceVersion,
  };
}

type SavedPreviewInput = Parameters<typeof prepareOwnedSavedPreviewSource>[0];

export async function createOwnedReactPreviewBuildRequestFromSavedSource(args: SavedPreviewInput) {
  const source = await prepareOwnedSavedPreviewSource(args);
  try {
    return createRegisteredProductionBuildJob(source);
  } catch (error) {
    if (error instanceof BuildPreparationError) {
      throw new ReactPreviewRequestError(error.code, error.message, 409);
    }
    throw error;
  }
}

/** Metadata-only control plane. All raw binary delivery remains behind the
 * authenticated authority endpoint and its exact manifest/head checks. */
export async function createOwnedDetachedReactPreviewSourceFromSavedSource(args: SavedPreviewInput, readObject?: (key:string)=>Promise<Uint8Array|null>) {
  if(isWorkingPreviewCursor(args.sourceVersion)){
    const {workingPreviewSource}=await import("./zoeWorkingPreview");
    try{return await workingPreviewSource({...args,sourceVersion:args.sourceVersion},readObject);}
    catch{throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Working checkpoint changed.",409);}
  }
  const project=await requireOwnedPreviewProject(args,createPrismaBuildProjectReader(prisma,{metadataOnly:true}));
  if(!Number.isSafeInteger(args.sourceVersion)||args.sourceVersion!==project.sourceVersion)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT",`Preview source is stale. Reload source v${project.sourceVersion}.`,409);
  try {
    const scope={ownerId:assertAuthenticatedBuildUser(args.access),buildProjectId:project.buildProjectId};
    const {createPrismaManagedBinaryPort}=await import("./prismaManagedBinaryPort");
    const record=await createPrismaManagedBinaryPort(prisma).readOwnedRevision({scope,sourceVersion:project.sourceVersion});
    if(!record)throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Saved preview source is unavailable.",409);
    const {prepareDetachedSavedPreviewRevision}=await import("./prepareDetachedSavedPreviewRevision");
    return prepareDetachedSavedPreviewRevision({scope,sourceVersion:project.sourceVersion,specification:project.specification,record,
      readObject:readObject??(async key=>(await import("./managedBinaryR2Read")).readManagedBinaryR2Object(key))});
  } catch(error) {
    if(error instanceof BuildPreparationError)throw new ReactPreviewRequestError(error.code,error.message,409);
    if(error instanceof BuildWorkspaceMutationError)throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Saved preview workspace is invalid.",409);
    throw error;
  }
}
