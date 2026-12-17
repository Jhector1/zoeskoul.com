import {describe,it,expect} from "vitest";
import {applyZoeExactSourcePatches,zoeSourceSha256,type ZoeExactSourcePatch} from "./zoeExactSourcePatch";
const source="// 😀\nconst a=old();\nconst b=old();\nconst c=old();\n";
const offsets=[source.indexOf("old"),source.indexOf("old",source.indexOf("old")+1),source.lastIndexOf("old")];
const hash=zoeSourceSha256(source);
const p=(index:number,offset:number,after="newLonger",before="old",sha256=hash):ZoeExactSourcePatch=>({index,offset,before,after,sha256});
const anchor=(index:number,before:string,after:string)=>p(index,-1,after,before,"");
describe("exact source-bound patch selection",()=>{
 it("applies selected repeated occurrences against one frozen file despite length changes",()=>{
  expect(applyZoeExactSourcePatches(source,[p(0,offsets[2]!,"z"),p(1,offsets[0]!)])).toEqual({content:"// 😀\nconst a=newLonger();\nconst b=old();\nconst c=z();\n"});
 });
 it("returns exact ambiguity positions and fingerprint, without picking a match",()=>{
  expect(applyZoeExactSourcePatches(source,[anchor(0,"old","new")])).toMatchObject({error:"PATCH_ANCHOR_AMBIGUOUS",patchIndex:0,sha256:hash,matchingOffsets:offsets,moreMatches:false});
  expect(applyZoeExactSourcePatches("aaaa",[anchor(0,"aaa","b")])).toMatchObject({error:"PATCH_ANCHOR_AMBIGUOUS",matchingOffsets:[0,1]});
 });
 it("fails closed on stale fingerprints, wrong offsets, wrong text and overlapping ranges",()=>{
  expect(applyZoeExactSourcePatches(source,[p(0,offsets[0]!,"new","old","0".repeat(64))])).toMatchObject({error:"PATCH_SOURCE_STALE"});
  expect(applyZoeExactSourcePatches(source,[p(0,offsets[0]!+1)])).toMatchObject({error:"PATCH_RANGE_MISMATCH"});
  expect(applyZoeExactSourcePatches(source,[p(0,offsets[0]!),p(1,offsets[0]!+1,"x","ld")])).toMatchObject({error:"PATCH_RANGE_OVERLAP"});
 });
 it("refuses mixed selection, invalid selectors and surrogate-splitting edits",()=>{
  expect(applyZoeExactSourcePatches(source,[p(0,offsets[0]!),anchor(1,"const c","const d")])).toMatchObject({error:"PATCH_SELECTOR_MIXED"});
  expect(applyZoeExactSourcePatches(source,[p(0,-2)])).toMatchObject({error:"PATCH_SELECTOR_INVALID"});
  expect(applyZoeExactSourcePatches(source,[p(0,source.indexOf("😀")+1,"x","\uDE00")])).toMatchObject({error:"PATCH_RANGE_MISMATCH"});
 });
 it("preserves sequential unique-anchor edits and reports rollback-relative ambiguity",()=>{
  expect(applyZoeExactSourcePatches(source,[anchor(0,"const a","const first"),anchor(1,"const first","let first")])).toEqual({content:source.replace("const a","let first")});
  expect(applyZoeExactSourcePatches(source,[anchor(0,"const a","const first"),anchor(1,"old","new")])).toMatchObject({error:"PATCH_ANCHOR_AMBIGUOUS",sha256:hash,matchingOffsets:offsets});
 });
 it("bounds only ambiguity response metadata and permits later ranges",()=>{
  const text="x ".repeat(80);
  expect(applyZoeExactSourcePatches(text,[anchor(0,"x","y")])).toMatchObject({error:"PATCH_ANCHOR_AMBIGUOUS",moreMatches:true,matchingOffsets:Array.from({length:32},(_,i)=>i*2)});
  expect(applyZoeExactSourcePatches(text,[p(0,158,"y","x",zoeSourceSha256(text))])).toEqual({content:text.slice(0,158)+"y "});
 });
});

it("returns current exact matches for stale, mismatched and missing anchors without changing bytes",()=>{
 const stale=applyZoeExactSourcePatches(source,[p(0,offsets[0]!,"new","old","0".repeat(64))]);
 expect(stale).toMatchObject({error:"PATCH_SOURCE_STALE",sha256:hash,matchingOffsets:offsets,moreMatches:false});
 expect(applyZoeExactSourcePatches(source,[p(0,offsets[0]!+1)])).toMatchObject({error:"PATCH_RANGE_MISMATCH",sha256:hash,matchingOffsets:offsets});
 expect(applyZoeExactSourcePatches(source,[anchor(0,"absent","new")])).toMatchObject({error:"PATCH_ANCHOR_MISSING",matchingOffsets:[],sha256:hash});
});
