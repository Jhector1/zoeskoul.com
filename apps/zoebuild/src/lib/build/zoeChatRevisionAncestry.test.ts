import {describe,it,expect} from "vitest";
import {zoeChatAncestors} from "./zoeChatRevisionAncestry";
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
  it("never guesses a missing, forward or internal parent",()=>{
    for(const links of [[row(42,{baseVersion:41}),row(40)], [row(42,{baseVersion:43}),row(43)], [row(42,{baseVersion:41}),row(41,{},"ZoeBuild internal managed history restore")], [row(42,{baseVersion:41}),row(41,{},null,50)]]) expect(zoeChatAncestors(42,links)).toEqual([]);
  });
  it("keeps selected scope and handles a missing selected revision conservatively",()=>{
    expect(zoeChatAncestors(41,[row(42,{baseVersion:41})])).toEqual([]);
    expect(zoeChatAncestors(41,[row(41,{baseVersion:41})])).toEqual([]);
  });
});
