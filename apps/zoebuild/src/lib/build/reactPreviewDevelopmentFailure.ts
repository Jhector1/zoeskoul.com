import {isPreviewSetupFailure} from "@zoeskoul/build-executor-contracts";
/** Public, allowlisted persistent capacity failures. Never render upstream text. */
export function developmentCapacityFailure(code: unknown) {
  if (code === "BUILD_PREVIEW_USER_PAUSED") return {code,message:"This preview was stopped. Resume it when you are ready."} as const;
  if (code === "BUILD_PREVIEW_OWNER_LIMIT") return {code, message:
    "You have reached your active preview limit. Select an existing preview and choose Stop preview to free a slot. Your saved projects are unchanged."} as const;
  if (code === "BUILD_PREVIEW_CAPACITY") return {code, message:
    "All preview slots are currently in use. Your saved project is unchanged. Retry when preview capacity is available."} as const;
  if (code === "RUNNER_DISK_LOW") return {code, message:
    "The preview server is low on disk space. Your saved project is unchanged. Retry after an administrator frees storage."} as const;
  if (code === "RUNNER_WORKSPACE_STORAGE_LIMIT") return {code, message:
    "The preview server has reached its workspace storage limit. Your saved project is unchanged. Retry after an administrator restores capacity."} as const;
  if (code === "FLY_PREVIEW_CAPACITY_FULL" || code === "BUILD_PREVIEW_ORIGIN_CAPACITY") return {code, message:
    "Preview capacity is temporarily full. Your saved project is unchanged. Retry when capacity is available."} as const;
  if (isPreviewSetupFailure(code)) {
    const message = code === "PREVIEW_STORAGE_CAPACITY_REQUIRED"
      ? "Your account needs more storage to prepare this preview. Stop unused previews or free account storage, then retry."
      : code === "PREVIEW_WORKSPACE_PERMISSIONS"
        ? "The preview server could not prepare a writable workspace. Retry or contact support."
        : code === "PREVIEW_DEPENDENCY_INSTALL_FAILED" || code === "PREVIEW_DEPENDENCY_INSTALL_TIMEOUT"
          ? "The preview server could not finish installing dependencies. Retry or contact support."
          : code === "PREVIEW_INSTALL_EXECUTOR_UNAVAILABLE"
            ? "The preview installation service is unavailable. Retry shortly or contact support."
            : "We could not verify available preview storage. Retry shortly. If this continues, contact support with the request ID.";
    return {code,message} as const;
  }
  return null;
}

export function developmentFailureRequestId(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}
