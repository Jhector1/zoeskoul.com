import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
/** Source export uses ZoeBuild's decoded project budget, not terminal limits. */
export const ZOE_SAVED_SOURCE_DOWNLOAD_BUDGET=Object.freeze({entries:ZOEBUILD_PROJECT_LIMITS.maxNodes,fileBytes:ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes,totalBytes:ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes});
