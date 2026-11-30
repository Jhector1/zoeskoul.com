import { BuildExecutorContractError, parseTrustedBuildJobRequest, splitDetachedTanstackBuildRequest, type ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { isResolvedDetachedTanstackSource } from "./tanstackDetachedMedia.js";

export function assertTanstackWorkerBuildRequest(
  request: ProductionBuildJobRequestV1,
): void {
  // Legacy HTTP input cannot opt into this lane. Only the in-process resolver
  // can mark frozen, checksum-verified bytes, after an authorized read.
  const parsed = isResolvedDetachedTanstackSource(request) &&
    (process.env.ZOEBUILD_DETACHED_MEDIA_PREVIEW_START_ENABLED === "true" ||
      process.env.ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED === "true")
    ? splitDetachedTanstackBuildRequest(request).request
    : parseTrustedBuildJobRequest(request);
  if (parsed.operation !== "production-build" ||
    parsed.stackId !== "tanstack-start-v1" ||
    parsed.templateId !== "tanstack-start-v1") {
    throw new BuildExecutorContractError("TanStack Worker build requires the canonical registered stack.");
  }
  const files = new Map(request.files.map((file) => [file.path, file.content]));
  for (const required of ["package.json", "pnpm-lock.yaml", "vite.config.ts",
    "wrangler.jsonc", "src/router.tsx", "src/routes/__root.tsx"]) {
    if (!files.get(required)?.trim()) {
      throw new BuildExecutorContractError(`TanStack Worker build is missing required source: ${required}.`);
    }
  }
  let manifest: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(files.get("package.json")!);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new BuildExecutorContractError("not an object");
    }
    manifest = value as Record<string, unknown>;
  } catch { throw new BuildExecutorContractError("TanStack Worker package manifest is invalid."); }
  const scripts = manifest.scripts as Record<string, unknown> | undefined;
  if (scripts?.build !== "vite build && tsc --noEmit" ||
    manifest.packageManager !== "pnpm@10.33.0") {
    throw new BuildExecutorContractError("TanStack Worker build requires the canonical scripts and package manager.");
  }
  // Registered versions and user dependencies remain governed by canonical
  // project dependency approval before this internal operation is activated.
}
