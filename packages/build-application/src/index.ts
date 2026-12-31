import type {
  ProjectSpecification,
} from "@zoeskoul/build-contracts";
import {
  materializeRegisteredBuildProject,
} from "@zoeskoul/build-materializer";
import type {
  BuildDependencyLockPolicy,
} from "@zoeskoul/build-template-registry";
import type {
  WorkspaceStateV2,
} from "@zoeskoul/workspace-contracts";
import { personalizeInitialGeneratedSite } from "./generatedSiteIdentity";

/**
 * Provider-neutral ZoeBuild application service.
 *
 * This layer owns orchestration only. It does not know Prisma, Neon,
 * Cloudflare, Docker, Stripe, HTTP routes, or authentication frameworks.
 */

export const BUILD_PROJECT_BOOTSTRAP_VERSION = 1 as const;

export type BuildProjectSpecification = ProjectSpecification;

export type InitialBuildProjectPersistenceInput = Readonly<{
  ownerId: string;
  title: string;
  description: string | null;
  language: WorkspaceStateV2["language"];
  workspace: WorkspaceStateV2;
  entryPath: string;
  activePath: string;
  specification: BuildProjectSpecification;
  stackId: string;
  templateId: string;
  dependencyLock: BuildDependencyLockPolicy | null;
}>;

export type InitialBuildProjectPersistenceResult = Readonly<{
  codeProjectId: string;
  buildProjectId: string;
  sourceVersion: number;
}>;

export interface BuildProjectPersistence {
  createInitialBuildProject(
    input: InitialBuildProjectPersistenceInput,
  ): Promise<InitialBuildProjectPersistenceResult>;
}

export type CreateBuildProjectInput = Readonly<{
  ownerId: string;
  specification: BuildProjectSpecification;
  createdAt: number;
  persistence: BuildProjectPersistence;
}>;

export type CreateBuildProjectResult = Readonly<{
  codeProjectId: string;
  buildProjectId: string;
  sourceVersion: 0;
  stackId: string;
  templateId: string;
  dependencyLock: BuildDependencyLockPolicy | null;
}>;

function requireNonEmpty(value: string, label: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new Error(`ZoeBuild ${label} is required.`);
  }
  return normalized;
}

function assertInitialPersistenceResult(
  result: InitialBuildProjectPersistenceResult,
): asserts result is InitialBuildProjectPersistenceResult & {
  sourceVersion: 0;
} {
  requireNonEmpty(result.codeProjectId, "CodeProject id");
  requireNonEmpty(result.buildProjectId, "BuildProject id");

  if (result.sourceVersion !== 0) {
    throw new Error(
      `ZoeBuild initial workspace must be uncommitted (version zero), received ${result.sourceVersion}.`,
    );
  }
}

export class BuildProjectDefinitionError extends Error {
  readonly code = "BUILD_PROJECT_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "BuildProjectDefinitionError";
  }
}

export async function createBuildProject(
  input: CreateBuildProjectInput,
): Promise<CreateBuildProjectResult> {
  const ownerId = requireNonEmpty(input.ownerId, "owner id");
  const title = requireNonEmpty(input.specification.name, "project name");
  requireNonEmpty(input.specification.stackId, "stack id");

  // TanStack Start is the only project architecture. Validation is performed
  // before materialization and persistence; never silently translate legacy
  // specifications into a new runtime.
  if (input.specification.stackId !== "tanstack-start-v1" ||
      input.specification.projectType !== "fullstack-app" ||
      input.specification.targets.length !== 1 ||
      input.specification.targets[0] !== "web" ||
      (input.specification.requirements.commerce &&
       input.specification.commerce?.storefrontRuntime !== "tanstack-start")) {
    throw new BuildProjectDefinitionError(
      "ZoeBuild creates TanStack Start web projects only.",
    );
  }

  if (input.specification.version !== BUILD_PROJECT_BOOTSTRAP_VERSION) {
    throw new Error(
      `Unsupported ZoeBuild specification version: ${input.specification.version}.`,
    );
  }

  let materialized: ReturnType<typeof materializeRegisteredBuildProject>;
  try {
    materialized = materializeRegisteredBuildProject({
      specification: input.specification,
      createdAt: input.createdAt,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Unknown project definition error.";
    throw new BuildProjectDefinitionError(
      `Unsupported ZoeBuild project definition: ${detail}`,
    );
  }

  const persisted = await input.persistence.createInitialBuildProject({
    ownerId,
    title,
    description: null,
    language: materialized.workspace.language,
    workspace: personalizeInitialGeneratedSite(materialized.workspace, title),
    entryPath: materialized.entryPath,
    activePath: materialized.activePath,
    specification: input.specification,
    stackId: materialized.stackId,
    templateId: materialized.templateId,
    dependencyLock: materialized.dependencyLock,
  });

  assertInitialPersistenceResult(persisted);

  return {
    codeProjectId: persisted.codeProjectId,
    buildProjectId: persisted.buildProjectId,
    sourceVersion: 0,
    stackId: materialized.stackId,
    templateId: materialized.templateId,
    dependencyLock: materialized.dependencyLock,
  };
}

/**
 * Product entitlement vocabulary is deliberately provider-neutral. The web
 * adapter may later source these grants from FeatureGrant/billing without
 * coupling this package to Prisma or a payment provider.
 */
export const BUILD_ENTITLEMENT_KEYS = [
  "build_create",
  "build_ai_generate",
  "build_ai_edit",
  "build_publish",
  "build_custom_domain",
  "build_database",
  "build_auth",
  "build_storage",
  "build_backend_runtime",
  "build_extended_compute",
  "build_extended_ai",
] as const;

export type BuildEntitlementKey = (typeof BUILD_ENTITLEMENT_KEYS)[number];

export type BuildAccessSnapshot = Readonly<{
  userId: string | null;
  entitlements: readonly BuildEntitlementKey[];
}>;

export type BuildAccessPolicy = Readonly<{
  /** Free authenticated users may bootstrap source-only projects. */
  allowAuthenticatedCreate: boolean;
}>;

export const DEFAULT_BUILD_ACCESS_POLICY: BuildAccessPolicy = {
  allowAuthenticatedCreate: true,
};

export type BuildAccessDecision = Readonly<{
  authenticated: boolean;
  userId: string | null;
  canCreateProject: boolean;
  canGenerateWithAi: boolean;
  canEditWithAi: boolean;
  canPublish: boolean;
  canUseCustomDomain: boolean;
  canProvisionDatabase: boolean;
  canProvisionAuth: boolean;
  canProvisionStorage: boolean;
  canProvisionBackendRuntime: boolean;
  canUseExtendedCompute: boolean;
  canUseExtendedAi: boolean;
}>;

function normalizedBuildUserId(value: string | null | undefined): string | null {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || null;
}

export function resolveBuildAccess(
  snapshot: BuildAccessSnapshot,
  policy: BuildAccessPolicy = DEFAULT_BUILD_ACCESS_POLICY,
): BuildAccessDecision {
  const userId = normalizedBuildUserId(snapshot.userId);
  const authenticated = Boolean(userId);
  const entitlements = new Set<BuildEntitlementKey>(snapshot.entitlements);
  const entitled = (key: BuildEntitlementKey) =>
    authenticated && entitlements.has(key);

  return {
    authenticated,
    userId,
    canCreateProject:
      authenticated &&
      (policy.allowAuthenticatedCreate || entitlements.has("build_create")),
    canGenerateWithAi: entitled("build_ai_generate"),
    canEditWithAi: entitled("build_ai_edit"),
    canPublish: entitled("build_publish"),
    canUseCustomDomain: entitled("build_custom_domain"),
    canProvisionDatabase: entitled("build_database"),
    canProvisionAuth: entitled("build_auth"),
    canProvisionStorage: entitled("build_storage"),
    canProvisionBackendRuntime: entitled("build_backend_runtime"),
    canUseExtendedCompute: entitled("build_extended_compute"),
    canUseExtendedAi: entitled("build_extended_ai"),
  };
}

export type BuildAccessErrorCode =
  | "BUILD_AUTH_REQUIRED"
  | "BUILD_ACCESS_DENIED";

export class BuildAccessError extends Error {
  constructor(readonly code: BuildAccessErrorCode, message: string) {
    super(message);
    this.name = "BuildAccessError";
  }
}

export function assertCanCreateBuildProject(
  snapshot: BuildAccessSnapshot,
  policy: BuildAccessPolicy = DEFAULT_BUILD_ACCESS_POLICY,
): string {
  const decision = resolveBuildAccess(snapshot, policy);
  if (!decision.authenticated || !decision.userId) {
    throw new BuildAccessError(
      "BUILD_AUTH_REQUIRED",
      "Sign in to create a ZoeBuild project.",
    );
  }
  if (!decision.canCreateProject) {
    throw new BuildAccessError(
      "BUILD_ACCESS_DENIED",
      "Your account cannot create ZoeBuild projects.",
    );
  }
  return decision.userId;
}


export function assertCanGenerateBuildWithAi(
  snapshot: BuildAccessSnapshot,
): string {
  const decision = resolveBuildAccess(snapshot);

  if (!decision.authenticated || !decision.userId) {
    throw new BuildAccessError(
      "BUILD_AUTH_REQUIRED",
      "Sign in to use ZoeBuild AI.",
    );
  }

  if (!decision.canGenerateWithAi) {
    throw new BuildAccessError(
      "BUILD_ACCESS_DENIED",
      "Your account does not have ZoeBuild AI generation access.",
    );
  }

  return decision.userId;
}


export type CreateBuildProjectCommandInput = Readonly<{
  access: BuildAccessSnapshot;
  specification: BuildProjectSpecification;
  createdAt: number;
  persistence: BuildProjectPersistence;
  policy?: BuildAccessPolicy;
}>;

export async function createBuildProjectCommand(
  input: CreateBuildProjectCommandInput,
): Promise<CreateBuildProjectResult> {
  const ownerId = assertCanCreateBuildProject(input.access, input.policy);
  return createBuildProject({
    ownerId,
    specification: input.specification,
    createdAt: input.createdAt,
    persistence: input.persistence,
  });
}

export {
  BuildSpecificationError,
  parseProjectSpecification,
} from "@zoeskoul/build-contracts";

/**
 * Provider-neutral Build project read model.
 *
 * Ownership stays authoritative on CodeProject. BuildProject is product/runtime
 * metadata attached 1:1 to that source project.
 */
export const BUILD_PROJECT_LIFECYCLE_STATUSES = [
  "draft",
  "planning",
  "generating",
  "validating",
  "ready",
  "deploying",
  "deployed",
  "failed",
  "archived",
] as const;

export type BuildProjectLifecycleStatus =
  (typeof BUILD_PROJECT_LIFECYCLE_STATUSES)[number];

export function isBuildProjectLifecycleStatus(
  value: unknown,
): value is BuildProjectLifecycleStatus {
  return (
    typeof value === "string" &&
    (BUILD_PROJECT_LIFECYCLE_STATUSES as readonly string[]).includes(value)
  );
}

export type BuildProjectSummaryRecord = Readonly<{
  buildProjectId: string;
  codeProjectId: string;
  title: string;
  description: string | null;
  status: BuildProjectLifecycleStatus;
  /** Committed publication metadata, not a public HTTP health assertion. */
  publishedSourceVersion?: number | null;
  stackId: string | null;
  sourceVersion: number;
  language: WorkspaceStateV2["language"];
  updatedAt: string;
}>;

/** A control-plane read deliberately has no workspace property. */
export type BuildProjectMetadataRecord = BuildProjectSummaryRecord &
  Readonly<{
    entryPath: string | null;
    activePath: string | null;
    specification: BuildProjectSpecification | null;
  }>;

export type BuildProjectDetailRecord = BuildProjectMetadataRecord &
  Readonly<{workspace: WorkspaceStateV2}>;

export interface BuildProjectReadPort<T extends BuildProjectMetadataRecord = BuildProjectDetailRecord> {
  listOwnedBuildProjects(ownerId: string): Promise<readonly BuildProjectSummaryRecord[]>;
  getOwnedBuildProject(
    ownerId: string,
    buildProjectId: string,
  ): Promise<T | null>;
}

export function assertAuthenticatedBuildUser(
  snapshot: BuildAccessSnapshot,
): string {
  const decision = resolveBuildAccess(snapshot);
  if (!decision.authenticated || !decision.userId) {
    throw new BuildAccessError(
      "BUILD_AUTH_REQUIRED",
      "Sign in to access ZoeBuild projects.",
    );
  }
  return decision.userId;
}

export async function listBuildProjectsCommand(input: Readonly<{
  access: BuildAccessSnapshot;
  reader: Pick<BuildProjectReadPort, "listOwnedBuildProjects">;
}>): Promise<readonly BuildProjectSummaryRecord[]> {
  const ownerId = assertAuthenticatedBuildUser(input.access);
  return input.reader.listOwnedBuildProjects(ownerId);
}

export async function getBuildProjectCommand<T extends BuildProjectMetadataRecord = BuildProjectDetailRecord>(input: Readonly<{
  access: BuildAccessSnapshot;
  buildProjectId: string;
  reader: BuildProjectReadPort<T>;
}>): Promise<T | null> {
  const ownerId = assertAuthenticatedBuildUser(input.access);
  const buildProjectId =
    typeof input.buildProjectId === "string" ? input.buildProjectId.trim() : "";

  if (!buildProjectId) {
    throw new BuildProjectDefinitionError("ZoeBuild project id is required.");
  }

  return input.reader.getOwnedBuildProject(ownerId, buildProjectId);
}

export type BuildSourceSavePersistenceInput = Readonly<{
  ownerId: string;
  buildProjectId: string;
  baseVersion: number;
  workspace: WorkspaceStateV2;
  clientInstanceId?: string | null;
  clientDraftUpdatedAt?: string | null;
}>;

export type BuildSourceSavePersistenceResult = Readonly<{
  sourceVersion: number;
  changed: boolean;
  workspaceChanged: boolean;
  updatedAt: string;
}>;

export interface BuildProjectSourceWritePort {
  saveOwnedBuildProjectSource(
    input: BuildSourceSavePersistenceInput,
  ): Promise<BuildSourceSavePersistenceResult | null>;
}

export class BuildSourceInputError extends Error {
  readonly code = "BUILD_SOURCE_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "BuildSourceInputError";
  }
}

export class BuildSourceConflictError extends Error {
  readonly code = "BUILD_SOURCE_CONFLICT" as const;

  constructor(
    readonly conflict: Readonly<{
      serverVersion: number;
      serverUpdatedAt: string;
      title: string;
    }>,
  ) {
    super("A newer ZoeBuild source version already exists.");
    this.name = "BuildSourceConflictError";
  }
}

type BuildSourceSaveCommandInput = Readonly<{
  access: BuildAccessSnapshot;
  buildProjectId: string;
  baseVersion: number;
  workspace: WorkspaceStateV2;
  writer: BuildProjectSourceWritePort;
  clientInstanceId?: string | null;
  clientDraftUpdatedAt?: string | null;
}>;

export async function saveBuildProjectSourceCommand(input: BuildSourceSaveCommandInput): Promise<BuildSourceSavePersistenceResult | null> {
  return saveBuildProjectSourceAtBase(input, false);
}

/** Server-owned first promotion. The persistence port independently requires exact funded verification evidence. */
export async function promoteInitialBuildProjectSourceCommand(input: BuildSourceSaveCommandInput): Promise<BuildSourceSavePersistenceResult | null> {
  if (input.baseVersion !== 0) throw new BuildSourceInputError("Initial promotion requires an uncommitted workspace.");
  return saveBuildProjectSourceAtBase(input, true);
}

async function saveBuildProjectSourceAtBase(input: BuildSourceSaveCommandInput, initialPromotion: boolean): Promise<BuildSourceSavePersistenceResult | null> {
  const ownerId = assertAuthenticatedBuildUser(input.access);
  const buildProjectId =
    typeof input.buildProjectId === "string" ? input.buildProjectId.trim() : "";

  if (!buildProjectId) {
    throw new BuildSourceInputError("ZoeBuild project id is required.");
  }

  if (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < (initialPromotion ? 0 : 1)) {
    throw new BuildSourceInputError(
      "ZoeBuild source baseVersion must be a positive integer.",
    );
  }

  return input.writer.saveOwnedBuildProjectSource({
    ownerId,
    buildProjectId,
    baseVersion: input.baseVersion,
    workspace: input.workspace,
    clientInstanceId: input.clientInstanceId?.trim() || null,
    clientDraftUpdatedAt: input.clientDraftUpdatedAt?.trim() || null,
  });
}

/**
 * Explicit application of an already-created ZoeBuild plan.
 *
 * Planning remains read-only. Applying is a separate owner-authorized mutation
 * with optimistic concurrency.
 */
export type BuildPlanApplyPersistenceInput = Readonly<{
  ownerId: string;
  buildProjectId: string;
  baseVersion: number;
  specification: BuildProjectSpecification;
  workspace: WorkspaceStateV2;
  entryPath: string;
  activePath: string;
  stackId: string;
  templateId: string;
  dependencyLock: BuildDependencyLockPolicy | null;
}>;

export type BuildPlanApplyPersistenceResult = Readonly<{
  sourceVersion: number;
  changed: boolean;
  workspaceChanged: boolean;
  updatedAt: string;
}>;

export interface BuildPlanApplyWritePort {
  applyOwnedBuildProjectPlan(
    input: BuildPlanApplyPersistenceInput,
  ): Promise<BuildPlanApplyPersistenceResult | null>;
}

export async function applyBuildProjectPlanCommand(
  input: Readonly<{
    access: BuildAccessSnapshot;
    buildProjectId: string;
    baseVersion: number;
    specification: BuildProjectSpecification;
    writer: BuildPlanApplyWritePort;
    createdAt: number;
  }>,
): Promise<BuildPlanApplyPersistenceResult | null> {
  const ownerId =
    assertAuthenticatedBuildUser(
      input.access,
    );

  const buildProjectId =
    typeof input.buildProjectId === "string"
      ? input.buildProjectId.trim()
      : "";

  if (!buildProjectId) {
    throw new BuildSourceInputError(
      "ZoeBuild project id is required.",
    );
  }

  if (
    !Number.isInteger(
      input.baseVersion,
    ) ||
    input.baseVersion < 1
  ) {
    throw new BuildSourceInputError(
      "ZoeBuild plan baseVersion must be a positive integer.",
    );
  }

  let materialized:
    ReturnType<
      typeof materializeRegisteredBuildProject
    >;

  try {
    materialized =
      materializeRegisteredBuildProject({
        specification:
          input.specification,

        createdAt:
          input.createdAt,
      });
  } catch (error) {
    const detail =
      error instanceof Error
        ? error.message
        : "Unknown project definition error.";

    throw new BuildProjectDefinitionError(
      `Unsupported ZoeBuild project definition: ${detail}`,
    );
  }

  return input.writer
    .applyOwnedBuildProjectPlan({
      ownerId,
      buildProjectId,

      baseVersion:
        input.baseVersion,

      specification:
        input.specification,

      workspace:
        personalizeInitialGeneratedSite(materialized.workspace, input.specification.name),

      entryPath:
        materialized.entryPath,

      activePath:
        materialized.activePath,

      stackId:
        materialized.stackId,

      templateId:
        materialized.templateId,

      dependencyLock:
        materialized.dependencyLock,
    });
}

// AI4B1: authenticated, immutable media storage application service.
export * from "./projectMediaStorage";
export {PROJECT_FILE_MAX_BYTES,PROJECT_FILE_MIMES,PROJECT_FILE_MIME_BY_EXTENSION,projectFileMimeForName,isWebsiteLibraryFileMime} from "@zoeskoul/build-contracts";

// AI4B2: private R2 object-storage adapter (server-owned credentials only).
export type * from "./cloudflareR2ObjectStore";
export {BuildMediaR2Error, planR2Multipart, r2MultipartPartBytes, R2_MULTIPART_OBJECT_MAX_BYTES,
 R2_ORIGINAL_RANGE_BYTES, PUBLISH_BUNDLE_BYTES_LIMIT, PUBLISH_UPLOAD_CHUNK_BYTES} from "./cloudflareR2ObjectStore";

export * from "./prismaBuildMediaCatalogCore";

// AI4B4A hotfix: one canonical media contract surface for the editor app.
export { ZOEBUILD_MEDIA_LIMITS, isZoeBuildMediaByteLengthAllowed, BuildMediaContractError, BUILD_MEDIA_LIMITS, buildMediaObjectKey, parseBuildMediaAsset, isPrivateVideoDimensions, isPrivateVideoDuration, isBuildMediaRasterProcessingEligible } from "@zoeskoul/build-contracts";

export * from "./cloudflareMediaOptimizer";

export * from "./projectMediaVariants";

export {buildMediaOptimizationProfile,planBuildMediaOptimization,BUILD_MEDIA_OPTIMIZATION_MAX_BYTES,LOCAL_ORIGINAL_VARIANT_MAX_PIXELS,isLocalOriginalVariantSource,type BuildMediaOptimizationProfileId} from "@zoeskoul/build-contracts";

export * from "./projectMediaOptimization";
