/** Private, download-only file intake. These are storage types, not AI provider kinds.
 * Never execute, expand archives or interpret documents during ingestion. */
export const PROJECT_FILE_MIME_BY_EXTENSION = Object.freeze({
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
} as const);
export const PROJECT_FILE_MAX_BYTES = 20 * 1024 * 1024;
/** Browser-safe original transport constants. The storage adapter can plan
 * wider parts above this envelope without imposing a commercial file limit. */
export const PRIVATE_ORIGINAL_PART_BYTES=16*1024*1024;
export const PRIVATE_ORIGINAL_MAX_PARTS=10_000;
export type ProjectFileMime = (typeof PROJECT_FILE_MIME_BY_EXTENSION)[keyof typeof PROJECT_FILE_MIME_BY_EXTENSION];
export const PROJECT_FILE_MIMES: readonly ProjectFileMime[] = Object.freeze(Object.values(PROJECT_FILE_MIME_BY_EXTENSION));
export function projectFileMimeForName(name: unknown): ProjectFileMime | null {
  if(typeof name !== "string" || name.length < 3 || name.length > 240 || name !== name.trim() ||
      /[\u0000-\u001f\u007f-\u009f\/\\<>:"|?*\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      /[\uD800-\uDFFF]/u.test(name) || name.startsWith(".")) return null;
  const ext = name.slice(name.lastIndexOf(".")+1).toLowerCase();
  return name.includes(".") && Object.hasOwn(PROJECT_FILE_MIME_BY_EXTENSION,ext)
    ? PROJECT_FILE_MIME_BY_EXTENSION[ext as keyof typeof PROJECT_FILE_MIME_BY_EXTENSION] : null;
}
