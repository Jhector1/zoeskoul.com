/** Only these codes may cross the private storage boundary. */
export const previewStorageFailures = [
  "PREVIEW_STORAGE_CAPACITY_REQUIRED",
  "PREVIEW_STORAGE_DATABASE_UNAVAILABLE",
  "PREVIEW_STORAGE_MEASUREMENT_REQUIRED",
  "PREVIEW_STORAGE_STALE_MEASUREMENT",
  "PREVIEW_STORAGE_INVALID_MEASUREMENT",
  "PREVIEW_STORAGE_INVENTORY_UNAVAILABLE",
  "PREVIEW_STORAGE_ACCOUNT_UNAVAILABLE",
  "PREVIEW_STORAGE_AUTHORITY_UNAVAILABLE",
  "PREVIEW_STORAGE_ADMISSION_UNCONFIRMED",
] as const;
export type PreviewStorageFailure = typeof previewStorageFailures[number];
export function isPreviewStorageFailure(code: unknown): code is PreviewStorageFailure {
  return previewStorageFailures.some(value => value === code);
}

export const previewSetupFailures = [...previewStorageFailures,
  "PREVIEW_WORKSPACE_PERMISSIONS", "PREVIEW_DEPENDENCY_INSTALL_FAILED",
  "PREVIEW_INSTALL_EXECUTOR_UNAVAILABLE", "PREVIEW_DEPENDENCY_INSTALL_TIMEOUT",
] as const;
export type PreviewSetupFailure = typeof previewSetupFailures[number];
export function isPreviewSetupFailure(code: unknown): code is PreviewSetupFailure {
  return previewSetupFailures.some(value => value === code);
}
