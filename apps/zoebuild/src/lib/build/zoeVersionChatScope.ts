import {activeSavedHistoryVersion} from "./activeSavedHistoryVersion";

export type ZoeVersionChatScope = Readonly<{sourceVersion:number;savedVersion:number}>;
const integer = (v:unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < 1_000_000_000;

export function decodeZoeVersionChatScope(value:unknown): ZoeVersionChatScope|null {
  if (!value || typeof value!=="object" || Array.isArray(value)) return null;
  const {sourceVersion,savedVersion}=value as Record<string,unknown>;
  return integer(sourceVersion) && integer(savedVersion) && savedVersion<=sourceVersion && (sourceVersion===0 ? savedVersion===0 : savedVersion>0)
    ? {sourceVersion,savedVersion} : null;
}
/** Source history deliberately reports no saved revision for an initial workspace.
 * Translate that exact owner-read shape to the private conversation bucket;
 * never accept null as a saved identity on the chat API or positive source heads. */
export function decodeZoeSourceHistoryChatScope(value:unknown,expectedSourceVersion:number):ZoeVersionChatScope|null {
  if (!value || typeof value!=="object" || Array.isArray(value)) return null;
  const data=value as Record<string,unknown>;
  if (data.ok!==true || !integer(expectedSourceVersion) || data.currentVersion!==expectedSourceVersion) return null;
  if (expectedSourceVersion===0) {
    return data.activeVersion===null && data.hasMore===false && Array.isArray(data.revisions) && data.revisions.length===0
      ? decodeZoeVersionChatScope({sourceVersion:0,savedVersion:0}) : null;
  }
  return decodeZoeVersionChatScope({sourceVersion:data.currentVersion,savedVersion:data.activeVersion});
}
export function scopeForCodeProject(currentVersion:number, meta:unknown):ZoeVersionChatScope {
  return {sourceVersion:currentVersion,savedVersion:activeSavedHistoryVersion(currentVersion,meta)};
}
export function matchingZoeVersionScope(a:ZoeVersionChatScope|null,b:ZoeVersionChatScope|null):boolean {
  return !!a && !!b && a.sourceVersion===b.sourceVersion && a.savedVersion===b.savedVersion;
}
