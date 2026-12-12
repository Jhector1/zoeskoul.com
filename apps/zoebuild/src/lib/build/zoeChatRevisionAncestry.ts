import {activeSavedHistoryVersion} from "./activeSavedHistoryVersion";

/** Metadata only: do not load source snapshots or infer parents by version order. */
export const ZOE_CHAT_REVISION_SCAN_LIMIT = 256;
export type ZoeChatRevisionLink = Readonly<{
  version:number; meta:unknown; createdAt:Date; note:string|null;
}>;
export type ZoeChatAncestor = Readonly<{savedVersion:number;createdAt?:{lt:Date}}>;

function record(value:unknown):Record<string,unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string,unknown> : null;
}

/** Metadata pages are a query batch size, not a product retention limit. */
type ParentCandidate=Readonly<{version:number;allowMissing:boolean}>;
function parentCandidate(child:ZoeChatRevisionLink):ParentCandidate|null {
  const metadata=record(child.meta);
  const base=metadata?.baseVersion;
  // Only the exact first-promotion marker may link to the private initial chat bucket.
  if(child.version===1 && base===0 && child.note==="ZoeBuild first verified application" && Number.isFinite(child.createdAt.getTime()))
    return {version:0,allowMissing:true};
  if(typeof base!=="number" || !Number.isSafeInteger(base) || base<1 || base>=child.version ||
      !Number.isFinite(child.createdAt.getTime())) return null;
  const version=activeSavedHistoryVersion(base,child.meta);
  const ambiguousRestore=version===base && (
    metadata?.lastMutation==="history-restore" || metadata?.activeHistoryVersion!==undefined ||
    metadata?.activeHistorySourceVersion!==undefined);
  return {version,allowMissing:!ambiguousRestore};
}

function acceptedParent(child:ZoeChatRevisionLink,candidate:ParentCandidate,parent:ZoeChatRevisionLink|undefined,absenceProven:boolean):ZoeChatAncestor|null {
  // The initial bucket is a sealed, unique project root: the server's
  // first-promotion marker is the authority, not a wall-clock cutoff.
  // There is no saved zero revision and no legal restore/write to it after V1.
  // Include its entire transcript, including same-millisecond commit events.
  // Ordinary positive-version ancestors retain their branch-specific cutoff.
  if(candidate.version===0)return parent?null:{savedVersion:0};
  if(!parent)return absenceProven&&candidate.allowMissing?{savedVersion:candidate.version,createdAt:{lt:child.createdAt}}:null;
  if(parent.version!==candidate.version||parent.version>=child.version||parent.note?.startsWith("ZoeBuild internal ")||
    !Number.isFinite(parent.createdAt.getTime())||parent.createdAt>child.createdAt)return null;
  return {savedVersion:parent.version,createdAt:{lt:child.createdAt}};
}

/** Retained single-page helper for offline audit callers. A saturated scan
 * cannot prove an absent parent. Use readZoeChatAncestors for live history. */
export function zoeChatAncestors(selected:number,revisions:readonly ZoeChatRevisionLink[]):ZoeChatAncestor[]{
  const byVersion=new Map(revisions.map(row=>[row.version,row]));
  const result:ZoeChatAncestor[]=[];
  let child=byVersion.get(selected);
  while(child){
    const candidate=parentCandidate(child);if(!candidate)break;
    const parent=byVersion.get(candidate.version);
    const accepted=acceptedParent(child,candidate,parent,revisions.length<ZOE_CHAT_REVISION_SCAN_LIMIT);
    if(!accepted)break;
    result.push(accepted);child=parent;
  }
  return result;
}

/** Fetch only pages needed by the exact descending parent chain. A full page
 * that does not reach the required parent is not evidence of absence; jump
 * directly to that parent's version. No numeric-range ancestry inference. */
export async function readZoeChatAncestors(selected:number,readPage:(atOrBelow:number)=>Promise<readonly ZoeChatRevisionLink[]>):Promise<ZoeChatAncestor[]>{
  let page:readonly ZoeChatRevisionLink[]=[];
  let upper=0;
  let byVersion=new Map<number,ZoeChatRevisionLink>();
  async function lookup(version:number):Promise<ZoeChatRevisionLink|undefined>{
    if(version<=upper&&(byVersion.has(version)||page.length<ZOE_CHAT_REVISION_SCAN_LIMIT||version>=page[page.length-1]!.version))return byVersion.get(version);
    const next=await readPage(version);
    if(next.length>ZOE_CHAT_REVISION_SCAN_LIMIT||next.some((row,i)=>!Number.isSafeInteger(row.version)||row.version<1||row.version>version||(i>0&&row.version>=next[i-1]!.version)))throw Error("BUILD_CHAT_REVISION_PAGE_INVALID");
    page=next;upper=version;byVersion=new Map(page.map(row=>[row.version,row]));
    return byVersion.get(version);
  }
  const result:ZoeChatAncestor[]=[];
  if(selected===0)return [];
  let child=await lookup(selected);
  while(child){
    const candidate=parentCandidate(child);if(!candidate)break;
    const parent=candidate.version===0?undefined:await lookup(candidate.version);
    const accepted=acceptedParent(child,candidate,parent,true);
    if(!accepted)break;
    result.push(accepted);child=parent;
  }
  return result;
}

/** Bound each database filter even when a branch has thousands of ancestors. */
export function* zoeChatScopeBatches<T>(scopes:readonly T[]):Generator<T[]>{
  for(let i=0;i<scopes.length;i+=ZOE_CHAT_REVISION_SCAN_LIMIT)yield scopes.slice(i,i+ZOE_CHAT_REVISION_SCAN_LIMIT);
}
