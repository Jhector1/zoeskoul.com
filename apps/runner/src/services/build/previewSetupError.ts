import type {PreviewSetupFailure} from "@zoeskoul/build-executor-contracts";

type Step = "storage_report" | "workspace_hold" | "private_install_hold" |
  "workspace_measurement" | "workspace_permissions" | "dependency_install";

export class PreviewSetupError extends Error {
  constructor(readonly code: PreviewSetupFailure, readonly step: Step) {
    super(code);
  }
}

export async function storageStep<T>(step: "workspace_hold" | "private_install_hold" | "workspace_measurement",
  run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    throw new PreviewSetupError(error instanceof PreviewSetupError ? error.code :
      "PREVIEW_STORAGE_MEASUREMENT_REQUIRED", step);
  }
}
