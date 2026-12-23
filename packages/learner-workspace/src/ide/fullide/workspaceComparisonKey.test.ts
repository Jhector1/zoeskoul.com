import {describe,it,expect} from "vitest";
import {makeWorkspaceComparisonKey,workspaceComparisonKeysEqual,combineWorkspaceComparisonKeys} from "./workspaceComparisonKey";
import {workspaceControlledContentKey,shouldHydrateWorkspaceSnapshot,resolveReadyWorkspaceReplacementRevision} from "./externalWorkspaceControl";
import {resolveFullIdeWorkspaceChangeOrigin} from "./workspaceChangeOrigin";

describe("memory-bounded exact workspace comparisons",()=>{
  const data="YWJj".repeat(1024*1024);
  const binary=(bytes:string)=>({encoding:"base64",data:bytes,mimeType:"image/png",sizeBytes:bytes.length/4*3,checksum:"sha256:"+"a".repeat(64)});
  const workspace=(bytes:string)=>({version:2,language:"web",entryFileId:"file",nodes:[{id:"file",kind:"file",name:"a.png",parentId:null,content:"",binary:binary(bytes)}]});
  it("keeps original byte strings out of serialized comparison structures",()=>{
    const key=workspaceControlledContentKey(workspace(data));
    expect(typeof key).not.toBe("string");
    if(typeof key==="string")throw Error("expected detached comparison payload");
    expect(key.structure.length).toBeLessThan(1024);expect(key.payloads).toHaveLength(1);expect(key.payloads[0]).toBe(data);
    expect(workspaceComparisonKeysEqual(key,workspaceControlledContentKey(workspace(data)))).toBe(true);
  });
  it("detects different bytes even with the same supplied checksum, size and MIME",()=>{
    const original=workspaceControlledContentKey(workspace(data));
    const changed=workspaceControlledContentKey(workspace(data.slice(0,-4)+"ZGVm"));
    expect(workspaceComparisonKeysEqual(original,changed)).toBe(false);
    expect(shouldHydrateWorkspaceSnapshot({currentKey:original,nextKey:changed,lastHydratedKey:original,authoritative:false})).toBe(true);
    expect(resolveReadyWorkspaceReplacementRevision({revision:2,requestedWorkspaceKey:changed,committedWorkspaceKey:original})).toBeUndefined();
    expect(resolveFullIdeWorkspaceChangeOrigin({pending:{beforeKey:original,token:1},currentKey:changed}).origin).toBe("user");
    expect(workspaceComparisonKeysEqual(combineWorkspaceComparisonKeys(original,"starter"),combineWorkspaceComparisonKeys(changed,"starter"))).toBe(false);
  });
  it("does not conflate binary payload order or metadata",()=>{
    expect(workspaceComparisonKeysEqual(makeWorkspaceComparisonKey([binary("YWJj"),binary("ZGVm")]),makeWorkspaceComparisonKey([binary("ZGVm"),binary("YWJj")]))).toBe(false);
    expect(workspaceComparisonKeysEqual(makeWorkspaceComparisonKey(binary("YWJj")),makeWorkspaceComparisonKey({...binary("YWJj"),mimeType:"image/jpeg"}))).toBe(false);
    expect(makeWorkspaceComparisonKey({content:"hello"})).toBe('{"content":"hello"}');
  });
});
