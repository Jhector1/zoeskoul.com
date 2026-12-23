import {describe,expect,it} from "vitest";
import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {ManagedBinaryCommittedRead} from "./managedBinaryCommit";
import {projectRevisionHistoryInspection} from "./revisionHistoryInspection";
import {compareSavedVersionSnapshots} from "./compareSavedVersions";
import {buildRevisionFilePreview} from "./sourceRevisionPolicy";
const scope={ownerId:"owner_12345",buildProjectId:"project_12345"};
const assetId="asset_123456789";
const version=7;
function record(bytes=Buffer.from([1,2,3]),name="hero.png"):ManagedBinaryCommittedRead<WorkspaceStateV2>{
  const hash=createHash("sha256").update(bytes).digest("hex");
  const stamp={createdAt:1,updatedAt:1};
  const workspace:WorkspaceStateV2={version:2,language:"web",leftPct:30,entryFileId:"app_123",activeFileId:"app_123",openTabs:["app_123"],expanded:[],stdin:"",nodes:[
    {...stamp,id:"src_123",name:"src",kind:"folder",parentId:null},
    {...stamp,id:"app_123",name:"App.tsx",kind:"file",parentId:"src_123",content:"export default function App(){return null;}"},
    {...stamp,id:"public_123",name:"public",kind:"folder",parentId:null},
    {...stamp,id:"image_123",name,kind:"file",parentId:"public_123",content:""},
  ]};
  return {kind:"managed",snapshot:{format:"zoebuild-r2-binary-snapshot-v1",sourceVersion:version,workspace},revision:{...scope,sourceVersion:version,bindings:[{...scope,nodeId:"image_123",path:`public/${name}`,assetId,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${hash}`,sha256:hash,mimeType:"image/png",byteLength:bytes.length}]}};
}
const inspect=(r=record())=>projectRevisionHistoryInspection({scope,sourceVersion:version,record:r});
describe("read-only immutable history inspection",()=>{
  it("returns only text and byte identity, not a saveable workspace or object keys",()=>{
    const r=record(),snapshot=inspect(r),node=snapshot.nodes.find(n=>n.id==="image_123");
    expect(node?.binary).toEqual({mimeType:"image/png",sizeBytes:3,checksum:`sha256:${r.revision.bindings[0]!.sha256}`});
    expect(JSON.stringify(snapshot)).not.toContain("project-media/");expect(JSON.stringify(snapshot)).not.toContain("AQID");
    expect(snapshot).not.toHaveProperty("version");
    expect(buildRevisionFilePreview(snapshot).files.map(file=>file.path)).toEqual(["src/App.tsx"]);
  });
  it("reports changed bytes and moved paths using manifest identities",()=>{
    expect(compareSavedVersionSnapshots(inspect(),inspect()).changes).toEqual([]);
    expect(compareSavedVersionSnapshots(inspect(),inspect(record(Buffer.from([1,2,4])))).changes).toEqual([{path:"public/hero.png",kind:"changed",group:"other"}]);
    expect(compareSavedVersionSnapshots(inspect(),inspect(record(Buffer.from([1,2,3]),"new.png"))).changes).toEqual([{path:"public/hero.png",kind:"removed",group:"other"},{path:"public/new.png",kind:"added",group:"other"}]);
  });
  it("derives legacy binary identity from actual bytes and compares it to managed identity",()=>{
    const r=record(),workspace=r.snapshot.workspace;
    const inline:WorkspaceStateV2={...workspace,nodes:workspace.nodes.map(node=>node.kind==="file"&&node.id==="image_123"?{...node,binary:{encoding:"base64" as const,mimeType:"image/png",data:"AQID",sizeBytes:3}}:node)};
    const legacy=projectRevisionHistoryInspection({scope,sourceVersion:version,record:{kind:"legacy",workspace:inline}});
    expect(compareSavedVersionSnapshots(legacy,inspect(r)).changes).toEqual([]);
  });
  it("fails closed on foreign, mismatched or stale manifest metadata",()=>{
    const r=record();
    expect(()=>projectRevisionHistoryInspection({scope:{...scope,ownerId:"foreign_123"},sourceVersion:version,record:r})).toThrow();
    expect(()=>projectRevisionHistoryInspection({scope,sourceVersion:8,record:r})).toThrow();
    expect(()=>inspect({...r,revision:{...r.revision,bindings:[{...r.revision.bindings[0]!,path:"public/other.png"}]}})).toThrow();
  });
});
