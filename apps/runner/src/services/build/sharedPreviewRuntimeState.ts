import { ZOEBUILD_PREVIEW_CAPACITY, ZOEBUILD_TIMING } from "@zoeskoul/build-executor-contracts";
import { PreviewStartCoordinator } from "./previewAdmissionPolicy.js";
import { PreviewProjectDrainRegistry } from "./previewProjectDrainPolicy.js";

/** The one in-process admission queue and project-deletion drain gate used by
 * both the currently active preview and the candidate TanStack runtime. */
export const sharedPreviewStartCoordinator = new PreviewStartCoordinator(
  ZOEBUILD_PREVIEW_CAPACITY.maxAdmittedStarts, ZOEBUILD_TIMING.startup.queueWaitMs);
export const sharedPreviewProjectDrains = new PreviewProjectDrainRegistry();
