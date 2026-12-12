import {describe,it,expect} from "vitest";
import {zoeChatAncestors,readZoeChatAncestors,zoeChatScopeBatches,ZOE_CHAT_REVISION_SCAN_LIMIT} from "./zoeChatRevisionAncestry";
const row=(version:number,meta:unknown={},note:string|null=null,at=version)=>({version,meta,note,createdAt:new Date(at*1000)});
const v=(rows:ReturnType<typeof zoeChatAncestors>)=>rows.map(r=>r.savedVersion);
describe("Saved chat revision ancestry",()=>{
  it("follows actual saved parents and bounds ancestor turns by the child commit",()=>{
    expect(zoeChatAncestors(42,[row(42,{baseVersion:41}),row(41,{baseVersion:38}),row(38)])).toEqual([
      {savedVersion:41,createdAt:{lt:new Date(42000)}},{savedVersion:38,createdAt:{lt:new Date(41000)}}]);
  });
  it("skips abandoned revisions after a branch from a restored selection",()=>{
    expect(v(zoeChatAncestors(46,[row(46,{baseVersion:45,activeHistoryVersion:41,activeHistorySourceVersion:45}),row(45,{baseVersion:44},"ZoeBuild internal ordinary history restore"),row(42,{baseVersion:41}),row(41,{baseVersion:38}),row(38)]))).toEqual([41,38]);
  });
  it("recognizes the previous legacy restore marker only for its exact source",()=>{
    expect(v(zoeChatAncestors(46,[row(46,{baseVersion:45,lastMutation:"history-restore",restoredSnapshotVersion:45,restoredFromVersion:41}),row(41)]))).toEqual([41]);
    expect(v(zoeChatAncestors(46,[row(46,{baseVersion:45,lastMutation:"history-restore",restoredSnapshotVersion:44,restoredFromVersion:41}),row(41)]))).toEqual([]);
  });
  it("never guesses an invalid, forward or internal parent",()=>{
    for(const links of [[row(42,{baseVersion:43}),row(43)], [row(42,{baseVersion:41}),row(41,{},"ZoeBuild internal managed history restore")], [row(42,{baseVersion:41}),row(41,{},null,50)]]) expect(zoeChatAncestors(42,links)).toEqual([]);
  });
  it("recovers the exact missing terminal parent without guessing older ancestry",()=>{
    const links=[row(4,{baseVersion:3}),row(3,{baseVersion:2}),row(1)];
    expect(zoeChatAncestors(4,links)).toEqual([
      {savedVersion:3,createdAt:{lt:new Date(4000)}},
      {savedVersion:2,createdAt:{lt:new Date(3000)}}]);
    expect(v(zoeChatAncestors(3,links.filter(r=>r.version<=3)))).toEqual([2]);
    expect(v(zoeChatAncestors(1,links.filter(r=>r.version<=1)))).toEqual([]);
  });
  it("uses the exact restored parent, never a guessed abandoned branch",()=>{
    expect(v(zoeChatAncestors(46,[row(46,{baseVersion:45,activeHistoryVersion:41,activeHistorySourceVersion:45}),row(44),row(40)]))).toEqual([41]);
    expect(v(zoeChatAncestors(46,[row(46,{baseVersion:45,activeHistoryVersion:41,activeHistorySourceVersion:44}),row(40)]))).toEqual([]);
  });
  it("does not treat a truncated metadata scan as proof of a missing snapshot",()=>{
    const links=[row(1000,{baseVersion:1}),...Array.from({length:ZOE_CHAT_REVISION_SCAN_LIMIT-1},(_,i)=>row(999-i))];
    expect(v(zoeChatAncestors(1000,links))).toEqual([]);
  });
  it("keeps selected scope and handles a missing selected revision conservatively",()=>{
    expect(zoeChatAncestors(41,[row(42,{baseVersion:41})])).toEqual([]);
    expect(zoeChatAncestors(41,[row(41,{baseVersion:41})])).toEqual([]);
  });
});

describe("Paged exact ancestry",()=>{
  const reader=(links:ReturnType<typeof row>[])=>async (version:number)=>links.filter(link=>link.version<=version).sort((a,b)=>b.version-a.version).slice(0,ZOE_CHAT_REVISION_SCAN_LIMIT);
  it("traverses more than two metadata pages without a display limit",async()=>{
    const links=Array.from({length:700},(_,i)=>row(i+1,i?{baseVersion:i}:{}));
    const requests:number[]=[];const read=reader(links);
    const result=await readZoeChatAncestors(700,async at=>{requests.push(at);return read(at)});
    expect(v(result)).toEqual(Array.from({length:699},(_,i)=>699-i));
    expect(requests).toEqual([700,444,188]);
    expect([...zoeChatScopeBatches(result)].map(batch=>batch.length)).toEqual([256,256,187]);
  });
  it("jumps across a distant restored parent and ignores abandoned branches",async()=>{
    const links=[row(1000,{baseVersion:999,activeHistoryVersion:3,activeHistorySourceVersion:999}),row(3,{baseVersion:2}),row(2),...Array.from({length:500},(_,i)=>row(999-i))];
    const requests:number[]=[];const read=reader(links);
    expect(v(await readZoeChatAncestors(1000,async at=>{requests.push(at);return read(at)}))).toEqual([3,2]);
    expect(requests).toEqual([1000,3]);
  });
  it("proves the exact missing bucket, never guesses predecessors",async()=>{
    const links=[row(1000,{baseVersion:2}),...Array.from({length:300},(_,i)=>row(999-i)),row(1)];
    expect(v(await readZoeChatAncestors(1000,reader(links)))).toEqual([2]);
    expect(v(await readZoeChatAncestors(9999,reader(links)))).toEqual([]);
  });
  it("rejects invalid page bounds rather than looping or broadening access",async()=>{
    await expect(readZoeChatAncestors(3,async()=>[row(4)])).rejects.toThrow("BUILD_CHAT_REVISION_PAGE_INVALID");
    await expect(readZoeChatAncestors(3,async()=>[row(3),row(3)])).rejects.toThrow("BUILD_CHAT_REVISION_PAGE_INVALID");
  });
});


describe("First verified application conversation root",()=>{
  const marker="ZoeBuild first verified application";
  const first=row(1,{baseVersion:0},marker);
  it("retains the whole initial transcript without inventing a saved revision zero",async()=>{
    expect(zoeChatAncestors(1,[first])).toEqual([{savedVersion:0}]);
    const requests:number[]=[];
    expect(await readZoeChatAncestors(1,async at=>{requests.push(at);return [first]})).toEqual([{savedVersion:0}]);
    expect(requests).toEqual([1]);
    expect(await readZoeChatAncestors(0,async()=>{throw Error("zero is not a saved revision")})).toEqual([]);
  });
  it("rejects missing, malformed, internal, or non-first proof",()=>{
    for(const invalid of [row(1,{baseVersion:0}),row(1,{baseVersion:"0"},marker),row(1,{baseVersion:1},marker),row(1,{baseVersion:0},"ZoeBuild internal lineage"),row(2,{baseVersion:0},marker),row(1,{baseVersion:0},marker,NaN)]){
      expect(zoeChatAncestors(invalid.version,[invalid])).toEqual([]);
    }
    expect(zoeChatAncestors(1,[first,row(0)])).toEqual([]);
  });
  it("keeps the root across edits and restored branches without widening positive cutoffs",async()=>{
    const links=[row(5,{baseVersion:4,activeHistoryVersion:1,activeHistorySourceVersion:4}),row(4,{baseVersion:3},"ZoeBuild internal lineage"),row(3,{baseVersion:2}),row(2,{baseVersion:1}),first];
    expect(zoeChatAncestors(3,links)).toEqual([{savedVersion:2,createdAt:{lt:new Date(3000)}},{savedVersion:1,createdAt:{lt:new Date(2000)}},{savedVersion:0}]);
    expect(await readZoeChatAncestors(5,async at=>links.filter(r=>r.version<=at))).toEqual([{savedVersion:1,createdAt:{lt:new Date(5000)}},{savedVersion:0}]);
  });
  it("retains the exact private root beyond multiple metadata pages",async()=>{
    const links=[...Array.from({length:699},(_,i)=>row(700-i,{baseVersion:699-i})),first];
    const chain=await readZoeChatAncestors(700,async at=>links.filter(r=>r.version<=at).slice(0,ZOE_CHAT_REVISION_SCAN_LIMIT));
    expect(chain).toHaveLength(700);
    expect(chain.at(-1)).toEqual({savedVersion:0});
  });
});
