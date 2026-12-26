import { createHash } from "node:crypto";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { PROJECT_DEPENDENCY_APPROVAL_PATH, registeredStarterBootstrapFiles, registeredFullStackLock, REGISTERED_FULLSTACK_MANIFEST, REGISTERED_FULLSTACK_LOCK } from "@zoeskoul/build-preparation";
import { env } from "../../lib/env.js";
import { resolveSandboxProfile } from "../execution/sandboxProfile.js";
import { registeredStarterLockIdentity } from "./executeDependencyLockBootstrap.js";
import { readPersistedBootstrapLock } from "./bootstrapPersistentLockCache.js";
import { buildProductionBuildContainerOptions } from "./executeProductionBuild.js";
import { trustedPrismaNativeToolCommand } from "./trustedBuildOperations.js";
import { TANSTACK_PREVIEW_INSTALL_COMMAND } from "./tanstackPreviewRuntimePolicy.js";
import type { TanstackPreviewIdentity } from "./tanstackPreviewIdentity.js";

/** Called only after the existing project owner, revision and dependency approval
 * checks. A user lock is never sufficient evidence to create a reusable layer.
 * Only a lock equal to a trusted persisted registered-starter resolution or
 * an exact release-owned full-stack lock may enter this lane. No user source, approval document or binary enters install. */
export async function registeredStarterDependencyLayer(
  request: ProductionBuildJobRequestV1,
  identity: Pick<TanstackPreviewIdentity, "runtimeImageId">,
  readLock: typeof readPersistedBootstrapLock = readPersistedBootstrapLock,
) {
  // Start with the narrow text-only starter class; customized and media-bearing
  // projects continue using their existing private dependency identities.
  if (env.workspaceFilesystemPolicy !== "shared-group-v1" || request.binaryFiles?.length || !/^sha256:[a-f0-9]{64}$/.test(identity.runtimeImageId)) return null;
  const locks = request.files.filter(file => file.path === "pnpm-lock.yaml");
  const approvals = request.files.filter(file => file.path === PROJECT_DEPENDENCY_APPROVAL_PATH);
  if (locks.length !== 1 || approvals.length !== 1) return null;
  const files = registeredStarterBootstrapFiles({
    stackId: request.stackId, templateId: request.templateId,
    files: request.files.filter(file => file.path !== "pnpm-lock.yaml" && file.path !== PROJECT_DEPENDENCY_APPROVAL_PATH),
  });
  if (!files) return null;
  // The bootstrap cache key includes the configured image/profile as well as
  // the immutable ID. Only the same configured runtime can supply this lock.
  if (resolveSandboxProfile("build-bootstrap").image !== resolveSandboxProfile("build-preview-install").image) return null;
  const lockKey = registeredStarterLockIdentity(files, identity.runtimeImageId);
  const releaseLock = registeredFullStackLock(files);
  const trustedLock = releaseLock ?? await readLock(env.workspaceRoot, lockKey);
  if (trustedLock === null || trustedLock !== locks[0]!.content) return null;
  return registeredLayerIdentity(files, trustedLock, identity.runtimeImageId, releaseLock!==null);
}

/** After normal owner, binary and source validation, a development preview
 * may mount an already verified registry layer even with passive media.
 * Return only a lookup key. A miss must materialize the entire private tree
 * and cannot enroll a media-bearing project in shared publication. */
export async function mediaPreviewDependencyKey(
  request:ProductionBuildJobRequestV1,
  identity:Pick<TanstackPreviewIdentity,"runtimeImageId">,
  readLock:typeof readPersistedBootstrapLock=readPersistedBootstrapLock,
){
  const {binaryFiles,...text}=request;
  if(!binaryFiles?.length||binaryFiles.some(file=>!file.path.startsWith("public/")||
     file.path.split("/").some(part=>!part||part.startsWith(".")||part==="node_modules")))return null;
  const registered=await registeredStarterDependencyLayer(text,identity,readLock);
  return registered?.key??null;
}

/** Only the embedded release profile is eligible for ownerless startup preparation.
 * This is not an authorization path for projects or arbitrary caller files. */
export function registeredFullStackStartupLayer(runtimeImageId: string) {
  if (env.workspaceFilesystemPolicy !== "shared-group-v1" || !/^sha256:[a-f0-9]{64}$/.test(runtimeImageId)) return null;
  if (resolveSandboxProfile("build-bootstrap").image !== resolveSandboxProfile("build-preview-install").image) return null;
  const files = [{path:"package.json",content:REGISTERED_FULLSTACK_MANIFEST}];
  if (registeredFullStackLock(files)!==REGISTERED_FULLSTACK_LOCK) return null;
  return registeredLayerIdentity(files, REGISTERED_FULLSTACK_LOCK, runtimeImageId, true);
}

function registeredLayerIdentity(files: readonly {path:string;content:string}[], trustedLock: string, runtimeImageId: string, releaseProfile: boolean) {
  const lockKey = registeredStarterLockIdentity(files, runtimeImageId);
  const installFiles = [...files, {path:"pnpm-lock.yaml", content:trustedLock}];
  const installPolicy = buildProductionBuildContainerOptions({
    workspaceDir:"/registered-starter-dependency-identity", command:TANSTACK_PREVIEW_INSTALL_COMMAND,
    step:"install", resourceContext:"tanstack-preview-install",
  });
  const nativeTool = trustedPrismaNativeToolCommand({files:installFiles},"prepare");
  // Native tool argv and its full installation policy are part of the public
  // layer identity. Retain the existing frontend starter key unchanged.
  const nativePolicy = nativeTool ? buildProductionBuildContainerOptions({
    workspaceDir:"/registered-starter-dependency-identity",command:nativeTool,
    step:"install",resourceContext:"tanstack-preview-install",
  }) : null;
  const key = createHash("sha256").update(JSON.stringify([
    "zoebuild-registered-starter-dependency-layer-v1", runtimeImageId,
    process.arch, lockKey, installFiles, installPolicy,
    ...(nativePolicy ? [nativePolicy] : []),
  ])).digest("hex");
  return {key, files:installFiles, releaseProfile};
}
