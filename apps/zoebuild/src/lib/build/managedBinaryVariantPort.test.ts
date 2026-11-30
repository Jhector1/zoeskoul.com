import {describe,it,expect,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {managedVariantAssetId,type ManagedBinaryRevision} from "./managedBinaryRevision";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({Prisma:{JsonNull:null,TransactionIsolationLevel:{Serializable:"Serializable",RepeatableRead:"RepeatableRead"}}}));
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const sourceAssetId=`asset_${"a".repeat(32)}`,sourceSha256="b".repeat(64),sha256="c".repeat(64),profileId="image-card-v1";
const identity=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${sourceAssetId}/${sourceSha256}/${profileId}`;
const row={...scope,identity,sourceAssetId,sourceSha256,profileId,sha256,objectKey:`${identity}/${sha256}`,mimeType:"image/webp",byteLength:123};
const revision:ManagedBinaryRevision={...scope,sourceVersion:2,bindings:[{...scope,assetId:managedVariantAssetId(row.objectKey),objectKey:row.objectKey,sha256,mimeType:row.mimeType,byteLength:row.byteLength,variant:{sourceAssetId,sourceSha256,profileId},path:"public/card.webp",nodeId:"node_image"}]};
const workspace:WorkspaceStateV2={version:2,language:"web",stdin:"",leftPct:30,expanded:[],openTabs:["node_entry"],entryFileId:"node_entry",activeFileId:"node_entry",nodes:[{id:"node_entry",kind:"file",name:"index.tsx",parentId:null,content:"export default function Home(){return null}",createdAt:1,updatedAt:1},{id:"node_public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1},{id:"node_image",kind:"file",name:"card.webp",parentId:"node_public",content:"",createdAt:1,updatedAt:1}]};
const prepared={scope,expectedBaseVersion:1,sourceVersion:2,revision,snapshot:{format:"zoebuild-r2-binary-snapshot-v1" as const,sourceVersion:2,workspace}};
function fixture(opts:{allow?:boolean;missing?:boolean;pinConflict?:boolean;stale?:boolean;read?:boolean;missingPin?:boolean}={}){
  const events:string[]=[];
  const head={id:"code_test",ownerId:scope.ownerId,currentVersion:opts.read||opts.stale?2:1,language:"web",settings:null,meta:null,visibility:"private",shareToken:null,workspace};
  const tx={buildProject:{findFirst:async()=>({id:scope.buildProjectId,stackId:"tanstack-start-v1",codeProject:head})},
    buildMediaVariant:{findMany:async()=>{events.push("catalog");return opts.missing?[]:[row];}},
    buildManagedBinaryUploadIntent:{findMany:async()=>{throw Error("UNEXPECTED_UPLOAD_JOURNAL");}},
    codeProject:{updateMany:async()=>{events.push("cas");return {count:1};}},
    codeProjectRevision:{create:async()=>{events.push("history");},findUnique:async()=>({snapshot:workspace,meta:{managedBinaryRevisionDigest:"fixture"}})},
    buildManagedBinaryRevision:{create:async()=>{events.push("manifest");},findUnique:async()=>({ownerId:scope.ownerId,manifest:revision})},
    buildManagedBinaryVariantPin:{createMany:async()=>{events.push("pin");return {count:opts.pinConflict?0:1};},findMany:async()=>opts.missingPin?[]:[{...scope,sourceVersion:2,variantIdentity:identity,variantSha256:sha256}]},
  };
  const client={$transaction:async(fn:(value:typeof tx)=>Promise<unknown>)=>{try{const result=await fn(tx);events.push("commit");return result;}catch(e){events.push("rollback");throw e;}}};
  return {events,port:createPrismaManagedBinaryPort(client as unknown as Parameters<typeof createPrismaManagedBinaryPort>[0],{allowCatalogVariants:opts.allow})};
}
describe("MEDIA4E2R2 existing transaction port",()=>{
  it("commits catalog pins with the source CAS, history and manifest, without journal calls",async()=>{
    const f=fixture({allow:true});expect(await f.port.commitOwnedRevision(prepared)).toEqual({kind:"committed",sourceVersion:2});expect(f.events).toEqual(["catalog","cas","history","manifest","pin","commit"]);
  });
  it("keeps the trusted variant commit opt-in disabled by default",async()=>{
    const f=fixture();await expect(f.port.commitOwnedRevision(prepared)).rejects.toThrow("MANAGED_DB_VARIANT_COMMIT_NOT_ENABLED");expect(f.events).toEqual(["rollback"]);
  });
  it("rejects missing catalog rows before the CAS",async()=>{
    const f=fixture({allow:true,missing:true});await expect(f.port.commitOwnedRevision(prepared)).rejects.toThrow("MANAGED_DB_VARIANT_CATALOG_UNVERIFIED");expect(f.events).toEqual(["catalog","rollback"]);
  });
  it("throws inside the transaction if pin insertion is incomplete",async()=>{
    const f=fixture({allow:true,pinConflict:true});await expect(f.port.commitOwnedRevision(prepared)).rejects.toThrow("MANAGED_DB_VARIANT_PIN_CONFLICT");expect(f.events).toEqual(["catalog","cas","history","manifest","pin","rollback"]);
  });
  it("returns stale CAS conflict without touching the catalog",async()=>{
    const f=fixture({allow:true,stale:true});expect(await f.port.commitOwnedRevision(prepared)).toEqual({kind:"conflict"});expect(f.events).toEqual(["commit"]);
  });
  it("reads a scoped pinned revision and refuses a missing pin",async()=>{
    const f=fixture({read:true});expect((await f.port.readOwnedRevision({scope,sourceVersion:2}))?.kind).toBe("managed");
    const bad=fixture({read:true,missingPin:true});await expect(bad.port.readOwnedRevision({scope,sourceVersion:2})).rejects.toThrow("MANAGED_DB_VARIANT_PIN_MISMATCH");
  });
});
