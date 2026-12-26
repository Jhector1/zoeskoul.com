import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {describe,it,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {managedVariantAssetId,validateManagedBinaryRevision,type ManagedBinaryBinding,type ManagedBinaryRevision} from "./managedBinaryRevision";
import {assertManagedImageReplacementDelta,type ManagedImageReplacementPromotion} from "./managedImageReplacementPromotion";
import {IMAGE_REPLACEMENT_PROVIDER} from "./managedImageReplacementCommand";
import type {ImageReplacementExecution} from "./managedImageReplacementJournal";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {managedBinaryRevisionDigestMetadata} from "./managedBinaryRevisionDigest";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({Prisma:{JsonNull:null,TransactionIsolationLevel:{Serializable:"Serializable",RepeatableRead:"RepeatableRead"}}}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("./prismaBuildMediaCatalog",()=>({requireWritableMediaProject:async()=>{}}));
vi.mock("./zoeAgentCommitOutcome",()=>({}));
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const sourceId=`asset_${"a".repeat(32)}`,replacementId=`asset_${"b".repeat(32)}`,otherId=`asset_${"c".repeat(32)}`;
const folderId=`folder_${"d".repeat(32)}`;
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const ts=new Date("2026-12-14T12:00:00.000Z");
const source={...scope,id:sourceId,kind:"image",visibility:"private",state:"ready",trashedAt:null as Date|null,sourceTrashVersion:null as number|null,folderTrashId:null,sha256:sha("source"),mimeType:"image/png",folderId:folderId as string|null,displayName:null as string|null,originalFileName:"hero.png",updatedAt:ts};
const replacement={...source,id:replacementId,sha256:sha("replacement"),folderId:null,originalFileName:"new.png"};
const promotion:ManagedImageReplacementPromotion={operationId:"operation_test",source:{id:source.id,sha256:source.sha256,mimeType:source.mimeType,folderId:source.folderId,displayName:source.displayName,originalFileName:source.originalFileName,updatedAt:ts.toISOString()},replacement:{id:replacement.id,sha256:replacement.sha256,mimeType:replacement.mimeType,folderId:replacement.folderId,displayName:replacement.displayName,originalFileName:replacement.originalFileName,updatedAt:ts.toISOString()}};
function binding(id:string,sourceSha256:string,nodeId:string,profileId:string):ManagedBinaryBinding{
 const identity=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${id}/${sourceSha256}/${profileId}`,checksum=sha(id+profileId),objectKey=`${identity}/${checksum}`;
 return {...scope,assetId:managedVariantAssetId(objectKey),objectKey,sha256:checksum,mimeType:"image/webp",byteLength:123,variant:{sourceAssetId:id,sourceSha256,profileId},nodeId,path:`public/${nodeId}.webp`};
}
const previous=validateManagedBinaryRevision({...scope,sourceVersion:5,bindings:[binding(sourceId,source.sha256,"node_hero","image-hero-v1"),binding(sourceId,source.sha256,"node_card","image-card-v1"),binding(otherId,sha("other"),"node_other","image-card-v1")]},scope,5);
const next=validateManagedBinaryRevision({...scope,sourceVersion:6,bindings:previous.bindings.map(b=>b.variant?.sourceAssetId===sourceId?binding(replacementId,replacement.sha256,b.nodeId,b.variant.profileId):b)},scope,6);
const before:WorkspaceStateV2={version:2,language:"web",stdin:"",leftPct:30,expanded:[],openTabs:["node_entry"],entryFileId:"node_entry",activeFileId:"node_entry",nodes:[{id:"node_entry",kind:"file",name:"index.tsx",parentId:null,content:"export default function Home(){return null}",createdAt:1,updatedAt:1},{id:"node_public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1},...previous.bindings.map(b=>({id:b.nodeId,kind:"file" as const,name:`${b.nodeId}.webp`,parentId:"node_public",content:"",createdAt:1,updatedAt:1}))]};
const after:WorkspaceStateV2={...before,nodes:before.nodes.map(n=>n.id==="node_hero"||n.id==="node_card"?{...n,updatedAt:2}:n)};
const delta={scope,baseVersion:5,previous,next,before,after,promotion};
const pins=(revision:ManagedBinaryRevision)=>revision.bindings.map(b=>({...scope,sourceVersion:revision.sourceVersion,variantIdentity:b.objectKey.slice(0,-65),variantSha256:b.sha256}));
const rows=next.bindings.map(b=>({...scope,identity:b.objectKey.slice(0,-65),sourceAssetId:b.variant!.sourceAssetId,sourceSha256:b.variant!.sourceSha256,profileId:b.variant!.profileId,sha256:b.sha256,mimeType:b.mimeType,byteLength:b.byteLength,objectKey:b.objectKey}));
const prepared={scope,expectedBaseVersion:5,sourceVersion:6,revision:next,snapshot:{format:"zoebuild-r2-binary-snapshot-v1" as const,sourceVersion:6,workspace:after}};
const operationId="12345678-1234-4234-8234-123456789abc";
const execution:ImageReplacementExecution={runId:"media-replacement:"+sha(JSON.stringify([scope.ownerId,scope.buildProjectId,operationId])),record:{kind:IMAGE_REPLACEMENT_PROVIDER,ownerId:scope.ownerId,operationId,baseVersion:5,sourceAssetId:sourceId,replacementAssetId:replacementId,sourceSha256:source.sha256,replacementSha256:replacement.sha256,sourceUpdatedAt:ts.toISOString(),replacementUpdatedAt:ts.toISOString(),attemptId:"22345678-1234-4234-8234-123456789abc"}};
// Simulates JSONB key order (length, then bytewise), including nested objects.
const jsonb=<T>(value:T):T=>JSON.parse(JSON.stringify(value,(_key,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.length-b.length||(a<b?-1:a>b?1:0))):v));
function fixture(opts:{verificationScope?:"media-only"|"runtime";jsonb?:boolean;canonical?:boolean;badDigest?:boolean;stale?:boolean;metadataChanged?:boolean;trashFails?:boolean;previousTrash?:boolean;pinFails?:boolean;foreign?:boolean;durable?:boolean;lostAttempt?:boolean;receiptFails?:boolean}={}){
 let state={summary:"",receipt:"running",version:opts.stale?6:5,workspace:structuredClone(before),history:[] as unknown[],manifests:[] as unknown[],newPins:[] as unknown[],assets:[{...source,...(opts.previousTrash?{trashedAt:ts}:{}),...(opts.metadataChanged?{displayName:"renamed.png"}: {})},{...replacement,...(opts.foreign?{ownerId:"foreign_owner"}: {})}]};
 const events:string[]=[];
 // A transactional in-memory adapter. The real organization service runs
 // against it; state is committed only if the whole callback resolves.
 const client={$transaction:async(fn:(tx:unknown)=>Promise<unknown>)=>{
  const working=structuredClone(state);
  const find=(where:Record<string,unknown>)=>working.assets.find(a=>Object.entries(where).every(([k,v])=>k==="kind"&&v&&typeof v==="object"&&"in" in v?Array.isArray(v.in)&&v.in.includes(a.kind):Object.is(a[k as keyof typeof a],v)));
  const tx={buildRun:{findFirst:async({where}:{where:{id:string;status:string;meta:{equals:unknown}}})=>{assert.equal(where.id,execution.runId);assert.equal(where.status,"running");assert.deepEqual(where.meta.equals,execution.record);return opts.lostAttempt?null:{id:execution.runId};},updateMany:async({where,data}:{where:{id:string;status:string;meta:{equals:unknown}};data:{status:string;summary:string}})=>{assert.equal(where.id,execution.runId);assert.equal(where.status,"running");assert.deepEqual(where.meta.equals,execution.record);events.push("receipt");if(opts.receiptFails)return {count:0};working.receipt=data.status;working.summary=data.summary;return {count:1};}},buildProject:{findFirst:async()=>({id:scope.buildProjectId,stackId:"tanstack-start-v1",codeProject:{id:"code_test",ownerId:scope.ownerId,currentVersion:working.version,language:"web",title:"Test",settings:null,meta:null,visibility:"private",shareToken:null}})},
    codeProject:{findFirst:async()=>({workspace:working.workspace}),updateMany:async({data}:{data:{currentVersion:number;workspace:WorkspaceStateV2}})=>{events.push("cas");working.version=data.currentVersion;working.workspace=data.workspace;return {count:1};}},
    codeProjectRevision:{findUnique:async()=>({snapshot:before,meta:opts.badDigest?{managedBinaryRevisionDigest:"0".repeat(64),...(opts.canonical?{managedBinaryRevisionDigestVersion:2}:{})}:opts.canonical?managedBinaryRevisionDigestMetadata(previous):{managedBinaryRevisionDigest:sha(JSON.stringify(previous))}}),create:async({data}:{data:unknown})=>{events.push("history");working.history.push(data);}},
    buildManagedBinaryRevision:{findUnique:async({where}:{where:{buildProjectId_sourceVersion:{sourceVersion:number}}})=>where.buildProjectId_sourceVersion.sourceVersion===5?({ownerId:scope.ownerId,manifest:opts.jsonb?jsonb(previous):previous}):null,create:async({data}:{data:unknown})=>{events.push("manifest");working.manifests.push(data);}},
    buildManagedBinaryVariantPin:{findMany:async()=>pins(previous),createMany:async({data}:{data:unknown[]})=>{events.push("pins");working.newPins.push(...data);return {count:opts.pinFails?0:data.length};}},
    buildMediaVariant:{findMany:async()=>rows},
    buildManagedBinaryUploadIntent:{findFirst:async()=>null},
    buildProjectFileFolder:{findFirst:async()=>({id:folderId})},
    buildMediaAsset:{findFirst:async({where}:{where:Record<string,unknown>})=>find(where)??null,updateMany:async({where,data}:{where:Record<string,unknown>;data:Record<string,unknown>})=>{const item=find(where);if(!item)return {count:0};const trash=Boolean(data.trashedAt);events.push(trash?"trash":"organize");if(trash&&opts.trashFails)return {count:0};Object.assign(item,data);return {count:1};}},
  };
  try{const result=await fn(tx);state=working;events.push("commit");return result;}catch(error){events.push("rollback");throw error;}
 }};
 return {port:createPrismaManagedBinaryPort(client as unknown as Parameters<typeof createPrismaManagedBinaryPort>[0],{general:true,allowCatalogVariants:true,imageReplacement:opts.durable?{...promotion,operationId,execution,verificationScope:opts.verificationScope}:promotion}),events,state:()=>state};
}
describe("atomic managed image and library replacement promotion",()=>{
 it("allows exactly the two bound profiles and preserves unrelated bindings and workspace",()=>{assertManagedImageReplacementDelta(delta);});
 it("refuses partial profile replacement or changes to unrelated bindings",()=>{
  for(const changed of [{...next,bindings:[next.bindings[0]!,previous.bindings[1]!,next.bindings[2]!]},{...next,bindings:[...next.bindings.slice(0,2),binding(otherId,sha("other"),"node_other","image-hero-v1")]}])assert.throws(()=>assertManagedImageReplacementDelta({...delta,next:changed}));
 });
 it("refuses changes to unrelated text, paths or editor state",()=>{
  for(const changed of [{...after,activeFileId:"node_other"},{...after,nodes:after.nodes.map(n=>n.id==="node_entry"&&n.kind==="file"?{...n,content:"bad"}:n)},{...after,nodes:after.nodes.map(n=>n.id==="node_card"?{...n,name:"moved.webp"}:n)}])assert.throws(()=>assertManagedImageReplacementDelta({...delta,after:changed}));
 });
 it("refuses a replacement asset already linked to the saved head",()=>{const prior={...previous,bindings:[...previous.bindings.slice(0,2),binding(replacementId,replacement.sha256,"node_other","image-card-v1")]};assert.throws(()=>assertManagedImageReplacementDelta({...delta,previous:prior}));});
 it("commits source, pins and library organization atomically",async()=>{
  const f=fixture();assert.deepEqual(await f.port.commitOwnedRevision(prepared),{kind:"committed",sourceVersion:6});const s=f.state();assert.equal(s.version,6);assert.equal(s.history.length,1);assert.equal(s.manifests.length,1);assert.equal(s.newPins.length,3);assert.equal(s.assets[0]!.sha256,source.sha256);assert.equal(s.assets[0]!.sourceTrashVersion,5);assert.ok(s.assets[0]!.trashedAt instanceof Date);assert.equal(s.assets[1]!.displayName,"hero.png");assert.equal(s.assets[1]!.folderId,folderId);assert.equal(s.assets[1]!.sha256,replacement.sha256);assert.deepEqual(f.events,["cas","history","manifest","pins","organize","trash","commit"]);
 });
 it("preserves an existing individual trash receipt while promoting the new original",async()=>{const f=fixture({previousTrash:true});await f.port.commitOwnedRevision(prepared);assert.deepEqual(f.state().assets[0]!.trashedAt,ts);assert.equal(f.state().assets[1]!.folderId,folderId);assert.ok(!f.events.includes("trash"));});
 it("rolls back the entire source promotion when catalog trash fails",async()=>{const f=fixture({trashFails:true});const old=structuredClone(f.state());await assert.rejects(f.port.commitOwnedRevision(prepared));assert.deepEqual(f.state(),old);assert.equal(f.events.at(-1),"rollback");});
 it("rolls back source and library on stale organization, foreign asset or failed pin insertion",async()=>{for(const opts of [{metadataChanged:true},{foreign:true},{pinFails:true}]){const f=fixture(opts);const old=structuredClone(f.state());await assert.rejects(f.port.commitOwnedRevision(prepared));assert.deepEqual(f.state(),old);assert.ok(!f.events.includes("organize"));assert.equal(f.events.at(-1),"rollback");}});
 it("promotes legacy and versioned manifests after JSONB reorders every object",async()=>{
  assert.notEqual(sha(JSON.stringify(previous)),sha(JSON.stringify(jsonb(previous))));
  for(const canonical of [false,true]){const f=fixture({jsonb:true,canonical});assert.deepEqual(await f.port.commitOwnedRevision(prepared),{kind:"committed",sourceVersion:6});assert.deepEqual((f.state().history[0] as {meta:unknown}).meta,{baseVersion:5,...managedBinaryRevisionDigestMetadata(next),managedImageReplacement:{operationId:promotion.operationId,sourceAssetId:sourceId,replacementAssetId:replacementId}});}
 });
 it("rejects unknown legacy and incorrect versioned digests without writing",async()=>{
  for(const canonical of [false,true]){const f=fixture({jsonb:true,canonical,badDigest:true});const old=structuredClone(f.state());await assert.rejects(f.port.commitOwnedRevision(prepared),/MANAGED_REPLACEMENT_MANIFEST_INTEGRITY_FAILED/);assert.deepEqual(f.state(),old);assert.deepEqual(f.events,["rollback"]);}
 });
 it("rejects stale source before writing anything",async()=>{const f=fixture({stale:true});const old=structuredClone(f.state());assert.deepEqual(await f.port.commitOwnedRevision(prepared),{kind:"conflict"});assert.deepEqual(f.state(),old);assert.deepEqual(f.events,["commit"]);});
});

describe("durable replacement receipt shares the source transaction",()=>{
 it("records media-only success without a runtime pass on an unverified base",async()=>{
   const f=fixture({durable:true,verificationScope:"media-only"});
   await f.port.commitOwnedRevision(prepared);
   assert.equal(f.state().summary,"Media replacement committed. Application runtime verification was not run.");
   const row=f.state().history[0] as {meta:{managedImageReplacement:unknown}};
   assert.deepEqual(row.meta.managedImageReplacement,{operationId,sourceAssetId:sourceId,replacementAssetId:replacementId,verificationScope:"media-only"});
 });
 it("commits the durable success receipt with the saved revision and organization",async()=>{const f=fixture({durable:true});assert.deepEqual(await f.port.commitOwnedRevision(prepared),{kind:"committed",sourceVersion:6});assert.equal(f.state().receipt,"succeeded");assert.deepEqual(f.events,["cas","history","manifest","pins","organize","trash","receipt","commit"]);});
 it("rolls back source, pins and organization when the final execution fence is lost",async()=>{const f=fixture({durable:true,receiptFails:true});const old=structuredClone(f.state());await assert.rejects(f.port.commitOwnedRevision(prepared),/MANAGED_REPLACEMENT_EXECUTION_LOST/);assert.deepEqual(f.state(),old);assert.equal(f.events.at(-1),"rollback");});
 it("rejects a superseded attempt before source mutation",async()=>{const f=fixture({durable:true,lostAttempt:true});const old=structuredClone(f.state());await assert.rejects(f.port.commitOwnedRevision(prepared),/MANAGED_REPLACEMENT_EXECUTION_LOST/);assert.deepEqual(f.state(),old);assert.deepEqual(f.events,["rollback"]);});
});
