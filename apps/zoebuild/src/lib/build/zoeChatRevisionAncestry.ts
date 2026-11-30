import {activeSavedHistoryVersion} from "./activeSavedHistoryVersion";

/** Metadata only: do not load source snapshots or infer parents by version order. */
export const ZOE_CHAT_REVISION_SCAN_LIMIT = 256;
export type ZoeChatRevisionLink = Readonly<{
  version:number; meta:unknown; createdAt:Date; note:string|null;
}>;
export type ZoeChatAncestor = Readonly<{savedVersion:number;createdAt:{lt:Date}}>;

function record(value:unknown):Record<string,unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string,unknown> : null;
}

/** A normal save carries its actual baseVersion and the prior head metadata.
 * An internal restore head is not a visible chat bucket. Follow its explicit
 * selected-version marker (also carried by the next ordinary/managed save).
 * Missing/ambiguous links truncate the prefix; never guess a numeric range.
 * An ancestor contributes only turns before its child was saved, so later
 * visits to that ancestor cannot appear in this descendant's transcript.
 */
export function zoeChatAncestors(selected:number, revisions:readonly ZoeChatRevisionLink[]): ZoeChatAncestor[] {
  const byVersion=new Map(revisions.map(row=>[row.version,row]));
  const result:ZoeChatAncestor[]=[];
  let child=byVersion.get(selected);
  while(child && result.length < ZOE_CHAT_REVISION_SCAN_LIMIT) {
    const base=record(child.meta)?.baseVersion;
    if(typeof base!=="number" || !Number.isSafeInteger(base) || base<1 || base>=child.version ||
        !Number.isFinite(child.createdAt.getTime())) break;
    const parentVersion=activeSavedHistoryVersion(base,child.meta);
    const parent=byVersion.get(parentVersion);
    // Internal records without an exact selection marker are not ancestry
    // evidence. This also fails closed for future internal-note variants.
    if(!parent || parent.version>=child.version || parent.note?.startsWith("ZoeBuild internal ") ||
        !Number.isFinite(parent.createdAt.getTime()) || parent.createdAt>child.createdAt) break;
    result.push({savedVersion:parent.version,createdAt:{lt:child.createdAt}});
    child=parent;
  }
  return result;
}
