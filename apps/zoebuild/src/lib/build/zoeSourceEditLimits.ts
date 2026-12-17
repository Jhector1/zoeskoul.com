/** Shared resource policy for saved source and exact source receipts. */
export const ZOE_BUILD_SOURCE_MAX_FILES = 300;
export const ZOE_BUILD_SOURCE_MAX_BYTES = 8 * 1024 * 1024;
export const ZOE_EDIT_MAX_FILES = ZOE_BUILD_SOURCE_MAX_FILES;
/** Legacy narrow presentation-only approval is not the source save limit. */
export const ZOE_PRESENTATION_AUTO_APPLY_MAX_FILES = 5;
/** Preserve the existing reviewed-PATCH transport resource limit. The edit
 * response carries three source copies (before, after, and new content); allow
 * that bounded shape rather than an unrelated 300 KB ceiling. These are wire
 * resource limits, not guarantees that every JSON encoding fits in one request. */
export const ZOE_EDIT_REQUEST_MAX_BYTES = ZOE_BUILD_SOURCE_MAX_BYTES + ZOE_BUILD_SOURCE_MAX_FILES * 1024 + 64 * 1024;
export const ZOE_EDIT_RESPONSE_MAX_BYTES = 3 * ZOE_EDIT_REQUEST_MAX_BYTES;
