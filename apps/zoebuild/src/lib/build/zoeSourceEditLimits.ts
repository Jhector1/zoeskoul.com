import { getIdeProductWorkspaceConfig } from "@zoeskoul/learner-workspace/lib/ide/ideProductConfig";

const ZOEBUILD_WORKSPACE = getIdeProductWorkspaceConfig("zoebuild").multiFile;
/** Shared resource policy for saved source and exact source receipts. */
export const ZOE_BUILD_SOURCE_MAX_FILES = ZOEBUILD_WORKSPACE.maxFiles;
export const ZOE_BUILD_SOURCE_MAX_BYTES = ZOEBUILD_WORKSPACE.maxWorkspaceBytes;
export const ZOE_EDIT_MAX_FILES = ZOE_BUILD_SOURCE_MAX_FILES;
/** Legacy narrow presentation-only approval is not the source save limit. */
export const ZOE_PRESENTATION_AUTO_APPLY_MAX_FILES = 5;
/** Reviewed-PATCH transport bounds remain separate from workspace limits. */
export const ZOE_EDIT_REQUEST_MAX_BYTES = ZOE_BUILD_SOURCE_MAX_BYTES + ZOE_BUILD_SOURCE_MAX_FILES * 1024 + 64 * 1024;
export const ZOE_EDIT_RESPONSE_MAX_BYTES = 3 * ZOE_EDIT_REQUEST_MAX_BYTES;
