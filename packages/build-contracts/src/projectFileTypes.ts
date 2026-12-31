import { ZOEBUILD_PROJECT_LIMITS, ZOEBUILD_MEDIA_LIMITS } from "./zoebuildResourcePolicy";
import {NATIVE_AV_MIME_BY_EXTENSION,WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION,type NativeAvMime,type WebsitePassiveAssetMime} from "./websiteBinaryAssets";

/** Native formats without a dedicated gallery kind use the existing private
 * attachment catalog. MP4 keeps its historical video kind and optimizer. */
export type WebsiteLibraryFileMime=Exclude<NativeAvMime,"video/mp4">|Exclude<WebsitePassiveAssetMime,"application/pdf">;
const nativeFileEntries=Object.entries({...NATIVE_AV_MIME_BY_EXTENSION,...WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION})
 .filter(([,mime])=>mime!=="video/mp4"&&mime!=="application/pdf").map(([ext,mime])=>[ext.slice(1),mime as WebsiteLibraryFileMime] as const);
export const WEBSITE_LIBRARY_FILE_MIME_BY_EXTENSION:Readonly<Record<string,WebsiteLibraryFileMime>>=Object.freeze(Object.fromEntries(nativeFileEntries));
const websiteFileMimes=new Set<string>(nativeFileEntries.map(([,mime])=>mime));
export function isWebsiteLibraryFileMime(mime:string):mime is WebsiteLibraryFileMime{return websiteFileMimes.has(mime);}


/** Private, download-only file intake. These are storage types, not AI provider kinds.
 * Never execute, expand archives or interpret documents during ingestion. */
export const PROJECT_FILE_MIME_BY_EXTENSION = Object.freeze({
  ...WEBSITE_LIBRARY_FILE_MIME_BY_EXTENSION,
  pdf: WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION[".pdf"],
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
} as const);
export const PROJECT_FILE_MAX_BYTES = ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
/** Browser-safe original transport constants. The storage adapter can plan
 * wider parts above this envelope without imposing a commercial file limit. */
export const PRIVATE_ORIGINAL_PART_BYTES=ZOEBUILD_MEDIA_LIMITS.originalPartBytes;
export const PRIVATE_ORIGINAL_RANGE_BYTES=ZOEBUILD_MEDIA_LIMITS.originalRangeBytes;
export const PRIVATE_ORIGINAL_MAX_PARTS=ZOEBUILD_MEDIA_LIMITS.originalMaxParts;
export type ProjectFileMime = (typeof PROJECT_FILE_MIME_BY_EXTENSION)[keyof typeof PROJECT_FILE_MIME_BY_EXTENSION] | WebsiteLibraryFileMime;
export const PROJECT_FILE_MIMES: readonly ProjectFileMime[] = Object.freeze([...new Set<ProjectFileMime>(Object.values(PROJECT_FILE_MIME_BY_EXTENSION))]);
export function projectFileMimeForName(name: unknown): ProjectFileMime | null {
  if(typeof name !== "string" || name.length < 3 || name.length > 240 || name !== name.trim() ||
      /[\u0000-\u001f\u007f-\u009f\/\\<>:"|?*\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      /[\uD800-\uDFFF]/u.test(name) || name.startsWith(".")) return null;
  const ext = name.slice(name.lastIndexOf(".")+1).toLowerCase();
  return name.includes(".") && Object.hasOwn(PROJECT_FILE_MIME_BY_EXTENSION,ext)
    ? (PROJECT_FILE_MIME_BY_EXTENSION as Readonly<Record<string,ProjectFileMime>>)[ext]! : null;
}
