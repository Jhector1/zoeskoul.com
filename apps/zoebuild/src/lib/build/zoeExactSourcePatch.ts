import {createHash} from "node:crypto";

/** All offsets refer to UTF-16 code units in an exact, owner-scoped source.
 * A ranged batch uses one frozen pre-action file, never shifted offsets.
 * This helper is pure: no filesystem access, model calls or source promotion. */
export type ZoeExactSourcePatch=Readonly<{before:string;after:string;offset:number;sha256:string;index:number}>;
export type ZoeExactSourcePatchFailure=Readonly<{error:string;patchIndex:number;sha256?:string;matchingOffsets?:readonly number[];moreMatches?:boolean;instruction?:string}>;
export const zoeSourceSha256=(content:string)=>createHash("sha256").update(content,"utf8").digest("hex");
function splitSurrogate(content:string,offset:number):boolean{
 return offset>0&&offset<content.length&&/[\uD800-\uDBFF]/.test(content[offset-1]!)&&/[\uDC00-\uDFFF]/.test(content[offset]!);
}
function matches(content:string,before:string){
 const offsets:number[]=[];let at=content.indexOf(before);
 while(at>=0&&offsets.length<32){offsets.push(at);at=content.indexOf(before,at+1);}
 return {matchingOffsets:offsets,moreMatches:at>=0};
}
export function applyZoeExactSourcePatches(source:string,patches:readonly ZoeExactSourcePatch[]):{content:string}|ZoeExactSourcePatchFailure{
 const fingerprint=zoeSourceSha256(source);
 if(!patches.length)return {error:"EMPTY_PATCHES",patchIndex:-1};
 const fail=(error:string,p:ZoeExactSourcePatch,detail:Partial<ZoeExactSourcePatchFailure>={}):ZoeExactSourcePatchFailure=>({error,patchIndex:p.index,sha256:fingerprint,...detail});
 for(const p of patches){
  if(!p.before.length||!Number.isSafeInteger(p.offset)||p.offset< -1||(p.offset===-1?p.sha256!=="":! /^[a-f0-9]{64}$/.test(p.sha256)))return fail("PATCH_SELECTOR_INVALID",p);
 }
 const ranged=patches[0]!.offset>=0;
 if(ranged){
  const ordered=[...patches].sort((a,b)=>a.offset-b.offset);
  let end=0;
  for(const p of ordered){
   if(p.offset<0)return fail("PATCH_SELECTOR_MIXED",p,{instruction:"Use only explicit ranges or only unique anchors per file in one action."});
   if(p.sha256!==fingerprint)return fail("PATCH_SOURCE_STALE",p,{...matches(source,p.before),instruction:"Inspect the current file and use its current sha256. Never guess a fingerprint."});
   if(p.offset>source.length||p.before.length>source.length-p.offset||splitSurrogate(source,p.offset)||splitSurrogate(source,p.offset+p.before.length)||source.slice(p.offset,p.offset+p.before.length)!==p.before)return fail("PATCH_RANGE_MISMATCH",p,{...matches(source,p.before),instruction:"Offset is a zero-based UTF-16 position in the pre-action file; before must exactly match that range."});
   if(p.offset<end)return fail("PATCH_RANGE_OVERLAP",p);
   end=p.offset+p.before.length;
  }
  // Assemble in ascending order using slices of the immutable original file.
  // Replacements of different lengths do not change later offsets.
  const chunks:string[]=[];let cursor=0;
  for(const p of ordered){chunks.push(source.slice(cursor,p.offset),p.after);cursor=p.offset+p.before.length;}
  chunks.push(source.slice(cursor));return {content:chunks.join("")};
 }
 // Unique anchors retain their existing ordered semantics. If a later anchor
 // fails after a prior edit, only return positions from the original file,
 // never offsets into an intermediate candidate that was rolled back.
 let content=source;
 for(const p of patches){
  if(p.offset!==-1)return fail("PATCH_SELECTOR_MIXED",p,{instruction:"Use only explicit ranges or only unique anchors per file in one action."});
  const start=content.indexOf(p.before);
  if(start<0)return fail("PATCH_ANCHOR_MISSING",p,{...matches(source,p.before),instruction:"No changes from this patch batch were retained; inspect the pre-action source."});
  if(content.indexOf(p.before,start+1)>=0)return fail("PATCH_ANCHOR_AMBIGUOUS",p,{...matches(source,p.before),instruction:"No changes from this patch batch were retained. Select the intended occurrence(s) using the returned pre-action offsets and sha256, or read the missing range. Do not blindly replace all occurrences."});
  if(splitSurrogate(content,start)||splitSurrogate(content,start+p.before.length))return fail("PATCH_RANGE_MISMATCH",p);
  content=content.slice(0,start)+p.after+content.slice(start+p.before.length);
 }
 return {content};
}
