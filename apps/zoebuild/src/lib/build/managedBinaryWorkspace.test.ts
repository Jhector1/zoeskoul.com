import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {describe,expect,it} from "vitest";
import {
  stripVerifiedManagedBinaryWorkspace,
  hydrateVerifiedManagedBinaryWorkspace,
  exactPathMap,
  projectVerifiedManagedBinaryWorkspace,
} from "./managedBinaryWorkspace";
import type {ManagedBinaryRevision} from "./managedBinaryRevision";
import type {ManagedWorkspaceNode} from "./managedBinaryWorkspace";

const scope={ownerId:"user_12345678",buildProjectId:"project_12345678"};
const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
const assetId="asset_123456789";
const hash="a930c2bb4e61c0682068f71c4ef427eefbb07098ecea9390e445e7af4b66a384";
const key=`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${hash}`;
const revision:ManagedBinaryRevision={...scope,sourceVersion:7,bindings:[{
  ...scope,nodeId:"image_node_0001",path:"public/assets/images/hero.png",assetId,
  objectKey:key,sha256:hash,mimeType:"image/png",byteLength:bytes.length,
}]};
const image={id:"image_node_0001",kind:"file" as const,name:"hero.png",parentId:"img_folder_01",content:"",binary:{encoding:"base64",data:Buffer.from(bytes).toString("base64"),mimeType:"image/png",sizeBytes:bytes.length}};
function workspace():{version:number;language:string;leftPct:number;entryFileId:string;activeFileId:string;openTabs:string[];expanded:string[];stdin:string;nodes:ManagedWorkspaceNode[]}{return {version:2,language:"web",leftPct:30,entryFileId:"index_node_01",activeFileId:"image_node_0001",openTabs:["image_node_0001"],expanded:[],stdin:"",nodes:[
  {id:"public_root_01",kind:"folder" as const,name:"public",parentId:null},
  {id:"assets_folder_01",kind:"folder" as const,name:"assets",parentId:"public_root_01"},
  {id:"img_folder_01",kind:"folder" as const,name:"images",parentId:"assets_folder_01"},
  image,
  {id:"index_node_01",kind:"file" as const,name:"index.tsx",parentId:null,content:"export const value = 7;"},
]};}
const store=async(key:string)=>key===revision.bindings[0].objectKey?Uint8Array.from(bytes):null;

describe("AI4B4E2B1: private R2-backed source envelope",()=>{
  it("strips managed image bytes without changing text source or navigation",async()=>{
    const w=workspace();const result=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:w});
    expect(result.format).toBe("zoebuild-r2-binary-snapshot-v1");
    expect(JSON.stringify(result)).not.toContain(image.binary.data);
    expect(result.workspace.nodes[4]).toEqual(w.nodes[4]);
    expect(result.workspace.activeFileId).toBe("image_node_0001");
    expect(w.nodes[3]).toEqual(image);
  });
  it("projects explicit references without reading originals or exposing storage identity",async()=>{
    const stored=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:workspace()});
    const projection=projectVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,stored});
    expect(projection.references).toEqual([{nodeId:image.id,path:"public/assets/images/hero.png",mimeType:"image/png",sizeBytes:bytes.length,checksum:`sha256:${hash}`}]);
    expect(JSON.stringify(projection)).not.toContain(key);
    expect(JSON.stringify(projection)).not.toContain(image.binary.data);
    expect(()=>projectVerifiedManagedBinaryWorkspace({scope:{...scope,ownerId:"attacker_1234"},revision,sourceVersion:7,stored})).toThrow();
  });
  it("hydrates exact bytes for old FullIDE and preview consumers",async()=>{
    const w=workspace();const stored=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:w});
    const restored=await hydrateVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,stored,readObject:store});
    expect(restored.nodes[3]).toEqual({...image,binary:{...image.binary,checksum:`sha256:${hash}`}});
    expect(restored.nodes[4]).toEqual(w.nodes[4]);
    expect(stored.workspace.nodes[3]).not.toHaveProperty("binary");
  });
  it("refuses owner swap, even with identical source version",async()=>{
    await expect(stripVerifiedManagedBinaryWorkspace({scope:{...scope,ownerId:"attacker_1234"},revision,sourceVersion:7,workspace:workspace()})).rejects.toThrow("MANAGED_BINARY_REVISION_MISMATCH");
  });
  it("refuses source version mismatch and stale historical hydration",async()=>{
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:8,workspace:workspace()})).rejects.toThrow("MANAGED_BINARY_REVISION_MISMATCH");
    const stored=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:workspace()});
    await expect(hydrateVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:8,stored,readObject:store})).rejects.toThrow();
  });
  it("rejects renamed file if binding path was not atomically revised",async()=>{
    const w=workspace();w.nodes[3]={...w.nodes[3],name:"renamed.png"};
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:w})).rejects.toThrow("MANAGED_WORKSPACE_BINDING_MISMATCH");
  });
  it("rejects deleted files with dangling live bindings",async()=>{
    const w=workspace();w.nodes.splice(3,1);
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:w})).rejects.toThrow("MANAGED_WORKSPACE_BINDING_MISMATCH");
  });
  it("rejects unbound image payloads before stripping",async()=>{
    const w=workspace();w.nodes.push({...image,id:"image_node_0002",name:"other.png"});
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:w})).rejects.toThrow("MANAGED_WORKSPACE_UNBOUND_IMAGE");
  });
  it("rejects mismatched inline bytes and MIME",async()=>{
    const w=workspace();w.nodes[3]={...image,binary:{...image.binary,data:Buffer.from([1,2,3]).toString("base64")}};
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:w})).rejects.toThrow("MANAGED_WORKSPACE_INLINE_INVALID");
    w.nodes[3]={...image,binary:{...image.binary,mimeType:"image/jpeg"}};
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:w})).rejects.toThrow("MANAGED_WORKSPACE_INLINE_INVALID");
  });
  it("rejects an incorrect manifest hash",async()=>{
    const changed={...revision,bindings:[{...revision.bindings[0],sha256:"0".repeat(64),objectKey:key.replace(hash,"0".repeat(64))}]};
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision:changed,sourceVersion:7,workspace:workspace()})).rejects.toThrow("MANAGED_WORKSPACE_INLINE_HASH_MISMATCH");
  });
  it("refuses object replacement or disappearance on hydration",async()=>{
    const stored=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:workspace()});
    await expect(hydrateVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,stored,readObject:async()=>null})).rejects.toThrow("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE");
    await expect(hydrateVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,stored,readObject:async()=>Uint8Array.from([...bytes.slice(0,-1),55])})).rejects.toThrow("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE");
  });
  it("rejects a stored snapshot that sneaks binary bytes back in",async()=>{
    const stored=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:workspace()});
    const forged={...stored,workspace:workspace()};
    await expect(hydrateVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,stored:forged,readObject:store})).rejects.toThrow("MANAGED_WORKSPACE_STRIPPED_BYTES_PRESENT");
  });
  it("rejects malformed parent graph and duplicate sibling names",async()=>{
    const w=workspace();w.nodes[0]={...w.nodes[0],parentId:"img_folder_01"};
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:w})).rejects.toThrow("MANAGED_WORKSPACE_PARENT_CYCLE");
    const d=workspace();d.nodes.push({id:"another_folder",kind:"folder",name:"PUBLIC",parentId:null});
    await expect(stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:d})).rejects.toThrow("MANAGED_WORKSPACE_SIBLING_CONFLICT");
  });
  it("rejects over-depth metadata before hydrating, in either traversal order",()=>{
    const nodes:ManagedWorkspaceNode[]=Array.from({length:ZOEBUILD_PROJECT_LIMITS.maxDepth+1},(_,i)=>({id:`folder_${i}`,kind:"folder",name:`folder-${i}`,parentId:i===0?null:`folder_${i-1}`}));
    expect(()=>exactPathMap(nodes)).toThrow("MANAGED_WORKSPACE_DEPTH_LIMIT");
    expect(()=>exactPathMap([...nodes].reverse())).toThrow("MANAGED_WORKSPACE_DEPTH_LIMIT");
    expect(exactPathMap(nodes.slice(0,-1)).size).toBe(ZOEBUILD_PROJECT_LIMITS.maxDepth);
  });
  it("supports historical revision no longer containing the former file",async()=>{
    const old=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,workspace:workspace()});
    const newer={...revision,sourceVersion:8,bindings:[]};
    const current=workspace();current.nodes.splice(3,1);current.activeFileId="index_node_01";current.openTabs=["index_node_01"];
    const empty=await stripVerifiedManagedBinaryWorkspace({scope,revision:newer,sourceVersion:8,workspace:current});
    const restoredOld=await hydrateVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion:7,stored:old,readObject:store});
    const restoredNew=await hydrateVerifiedManagedBinaryWorkspace({scope,revision:newer,sourceVersion:8,stored:empty,readObject:store});
    expect(restoredOld.nodes.some(n=>n.id==="image_node_0001")).toBe(true);
    expect(restoredNew.nodes.some(n=>n.id==="image_node_0001")).toBe(false);
  });
  it("supports empty media project without creating synthetic folders",async()=>{
    const rev={...revision,bindings:[]};
    const w={...workspace(),nodes:[{id:"index_node_01",kind:"file" as const,name:"index.tsx",parentId:null,content:"export default 1"}]};
    const stored=await stripVerifiedManagedBinaryWorkspace({scope,revision:rev,sourceVersion:7,workspace:w});
    expect(stored.workspace.nodes).toHaveLength(1);
    const opened=await hydrateVerifiedManagedBinaryWorkspace({scope,revision:rev,sourceVersion:7,stored,readObject:store});
    expect(opened.nodes).toEqual(w.nodes);
  });
});


describe("FAST15B2 bounded verified hydration",()=>{
  async function fixture(){
    const w=workspace();
    const bindings=Array.from({length:7},(_,i)=>({...revision.bindings[0],
      nodeId:`batch_node_${i}`,path:`public/assets/images/batch-${i}.png`,
      assetId:`asset_batch_${i}`,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/asset_batch_${i}/${hash}`}));
    w.nodes.splice(3,1,...bindings.map((binding,i)=>({...image,id:binding.nodeId,name:`batch-${i}.png`})));
    w.activeFileId=bindings[0].nodeId;w.openTabs=[w.activeFileId];
    const rev={...revision,bindings};
    const stored=await stripVerifiedManagedBinaryWorkspace({scope,revision:rev,sourceVersion:7,workspace:w});
    return {w,rev,stored};
  }
  it("overlaps reads, caps each batch at three, preserves exact bytes and order",async()=>{
    const {w,rev,stored}=await fixture();let active=0,peak=0,reads=0;
    const restored=await hydrateVerifiedManagedBinaryWorkspace({scope,revision:rev,sourceVersion:7,stored,
      readObject:async()=>{reads++;active++;peak=Math.max(peak,active);await new Promise<void>(r=>setTimeout(r,5));active--;return bytes;}});
    expect(reads).toBe(7);expect(peak).toBe(3);expect(active).toBe(0);
    expect(restored.nodes.map(n=>n.id)).toEqual(w.nodes.map(n=>n.id));
    expect(restored.nodes.filter(n=>n.binary).map(n=>n.binary?.checksum)).toEqual(Array(7).fill(`sha256:${hash}`));
  });
  it("drains the failed batch and never starts later batches",async()=>{
    const {rev,stored}=await fixture();let active=0,reads=0;
    await expect(hydrateVerifiedManagedBinaryWorkspace({scope,revision:rev,sourceVersion:7,stored,
      readObject:async key=>{reads++;active++;try{
        if(key===rev.bindings[0].objectKey)return null;
        await new Promise<void>(r=>setTimeout(r,10));return bytes;
      }finally{active--;}}})).rejects.toThrow("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE");
    expect(reads).toBe(3);expect(active).toBe(0);
    expect(stored.workspace.nodes.every(n=>!n.binary)).toBe(true);
  });
  it("rejects the full byte budget before any object read",async()=>{
    const {rev,stored}=await fixture();let reads=0;
    const oversized={...rev,bindings:rev.bindings.map(b=>({...b,byteLength:Math.floor(ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes/rev.bindings.length)+1}))};
    await expect(hydrateVerifiedManagedBinaryWorkspace({scope,revision:oversized,sourceVersion:7,stored,
      readObject:async()=>{reads++;return bytes;}})).rejects.toThrow("MANAGED_WORKSPACE_TOTAL_LIMIT");
    expect(reads).toBe(0);
  });
});
