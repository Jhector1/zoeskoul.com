import {createHash} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import JSZip from "jszip";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {parseSavedSourceArchiveRequest,planSavedSourceArchive} from "./savedSourceArchive";
import {stripVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import type {ManagedBinaryRevision} from "./managedBinaryRevision";
const scope={ownerId:"user_12345678",buildProjectId:"project_12345678"},sourceVersion=7;
const bytes=Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1);
const hash=createHash("sha256").update(bytes).digest("hex");
async function fixture(){
 const first="node_image_01",second="node_image_02",stamp={createdAt:1,updatedAt:1};
 const binary={encoding:"base64" as const,data:Buffer.from(bytes).toString("base64"),mimeType:"image/png",sizeBytes:bytes.length,checksum:`sha256:${hash}`};
 const workspace={version:2,language:"web",leftPct:30,entryFileId:"entry",activeFileId:"entry",openTabs:["entry"],expanded:[],stdin:"",nodes:[
  {...stamp,id:"public",name:"public",parentId:null,kind:"folder"},
  {...stamp,id:first,name:"hero.png",parentId:"public",kind:"file",content:"",binary},
  {...stamp,id:second,name:"other.png",parentId:"public",kind:"file",content:"",binary},
  {...stamp,id:"entry",name:"index.tsx",parentId:null,kind:"file",content:"export const value=7;"},
  {...stamp,id:"empty",name:"empty.ts",parentId:null,kind:"file",content:""},
  {...stamp,id:"folder",name:"empty-folder",parentId:null,kind:"folder"},
 ]} as WorkspaceStateV2;
 const revision:ManagedBinaryRevision={...scope,sourceVersion,bindings:[first,second].map((id,i)=>{const assetId=`asset_12345678${i}`;return {...scope,nodeId:id,path:`public/${i?"other":"hero"}.png`,assetId,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${hash}`,sha256:hash,mimeType:"image/png",byteLength:bytes.length};})};
 const snapshot=await stripVerifiedManagedBinaryWorkspace({scope,revision,sourceVersion,workspace});
 const readObject=vi.fn(async(key:string)=>revision.bindings.some(b=>b.objectKey===key)?Uint8Array.from(bytes):null);
 return {scope,sourceVersion,record:{kind:"managed" as const,revision,snapshot},readObject,first,second};
}
describe("saved source archive",()=>{
 it("plans zero object reads, then retrieves only selected revision bytes",async()=>{
  const f=await fixture();const plan=planSavedSourceArchive({...f,selection:{kind:"assets",nodeIds:[f.first]}});
  expect(f.readObject).not.toHaveBeenCalled();expect(plan.entries).toHaveLength(1);
  expect(await plan.read(plan.entries[0]!)).toEqual(bytes);
  expect(f.readObject).toHaveBeenCalledExactlyOnceWith(f.record.revision.bindings[0]!.objectKey);
 });
 it("streams a complete project archive including empty text files and directories",async()=>{
  const f=await fixture();const plan=planSavedSourceArchive({...f,selection:{kind:"project"}});
  expect(f.readObject).not.toHaveBeenCalled();const zip=await JSZip.loadAsync(await new Response(plan.stream()).arrayBuffer());
  expect(await zip.file("public/hero.png")!.async("uint8array")).toEqual(bytes);
  expect(await zip.file("index.tsx")!.async("string")).toBe("export const value=7;");
  expect(await zip.file("empty.ts")!.async("string")).toBe("");expect(zip.files["empty-folder/"]?.dir).toBe(true);
  expect(f.readObject).toHaveBeenCalledTimes(2);
 });
 it("rejects forged owners, missing nodes and corrupt objects",async()=>{
  const f=await fixture();expect(()=>planSavedSourceArchive({...f,scope:{...scope,ownerId:"other_owner_123"},selection:{kind:"project"}})).toThrow();
  expect(()=>planSavedSourceArchive({...f,selection:{kind:"assets",nodeIds:["missing"]}})).toThrow();
  const broken=planSavedSourceArchive({...f,selection:{kind:"project"},readObject:async()=>Uint8Array.of(1)});
  await expect(new Response(broken.stream()).arrayBuffer()).rejects.toThrow();
 });
 it("rejects unknown fields, duplicate IDs and protected or unsafe paths",()=>{
  for(const selection of [{kind:"assets",nodeIds:["x","x"]},{kind:"file",path:"../a.ts"},{kind:"file",path:".env"},{kind:"project",objectKey:"private"}])expect(parseSavedSourceArchiveRequest({sourceVersion,selection})).toBeNull();
  expect(parseSavedSourceArchiveRequest({sourceVersion,selection:{kind:"project"}})).toEqual({sourceVersion,selection:{kind:"project"}});
 });
});
