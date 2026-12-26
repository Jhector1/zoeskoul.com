import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {describe,it} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {ManagedBinaryCommittedRead} from "./managedBinaryCommit";
import {managedVariantAssetId,validateManagedBinaryRevision,type ManagedBinaryBinding} from "./managedBinaryRevision";
import {planCatalogSourceLifecycle} from "./catalogSourceLifecyclePlan";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const original=`asset_${"a".repeat(32)}`,other=`asset_${"b".repeat(32)}`;
const sha=(text:string)=>createHash("sha256").update(text).digest("hex");
function variant(nodeId:string,sourceAssetId:string,profileId:string):ManagedBinaryBinding{
 const sourceSha256=sha(sourceAssetId),sha256=sha(nodeId);
 const objectKey=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${sourceAssetId}/${sourceSha256}/${profileId}/${sha256}`;
 return {...scope,nodeId,path:`public/${nodeId}.webp`,assetId:managedVariantAssetId(objectKey),objectKey,sha256,mimeType:"image/webp",byteLength:20,variant:{sourceAssetId,sourceSha256,profileId}};
}
const bindings=[variant("node_hero",original,"image-hero-v1"),variant("node_card",original,"image-card-v1"),variant("node_other",other,"image-card-v1")];
const workspace:WorkspaceStateV2={version:2,language:"web",stdin:"",leftPct:30,expanded:["node_public"],openTabs:["node_entry","node_hero"],entryFileId:"node_entry",activeFileId:"node_hero",nodes:[{id:"node_entry",kind:"file",name:"index.tsx",parentId:null,content:"export default function Home(){return null}",createdAt:1,updatedAt:1},{id:"node_public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1},...bindings.map(b=>({id:b.nodeId,kind:"file" as const,name:`${b.nodeId}.webp`,parentId:"node_public",content:"",createdAt:1,updatedAt:1}))]};
function record(sourceVersion=5,ws=workspace,bs:readonly ManagedBinaryBinding[]=bindings):ManagedBinaryCommittedRead<WorkspaceStateV2>{return {kind:"managed",revision:validateManagedBinaryRevision({...scope,sourceVersion,bindings:bs},scope,sourceVersion),snapshot:{format:"zoebuild-r2-binary-snapshot-v1",sourceVersion,workspace:ws}};}
const empty=new Set<string>();
const trash=()=>planCatalogSourceLifecycle(scope,record(),new Set([original]),[]);
const saved=(plan:ReturnType<typeof trash>):ManagedBinaryCommittedRead<WorkspaceStateV2>=>({kind:"managed",revision:plan.revision,snapshot:plan.snapshot});
describe("catalog source lifecycle planner",()=>{
 it("removes both derivative aliases and leaves unrelated files, bindings, and history intact",()=>{const head=record(),prior=structuredClone(head);const p=planCatalogSourceLifecycle(scope,head,new Set([original]),[]);assert.equal(p.sourceVersion,6);assert.deepEqual(p.revision.bindings,[bindings[2]]);assert.deepEqual(p.snapshot.workspace.nodes.map(n=>n.id),["node_entry","node_public","node_other"]);assert.equal(p.snapshot.workspace.activeFileId,"node_entry");assert.deepEqual(p.snapshot.workspace.openTabs,["node_entry"]);assert.deepEqual(head,prior);});
 it("restores exact previous node ids, paths, and bindings without rolling back newer text edits",()=>{const p=trash(),current=saved(p);current.snapshot.workspace.nodes[0]={...current.snapshot.workspace.nodes[0]!,updatedAt:99};const restored=planCatalogSourceLifecycle(scope,current,empty,[{assetId:original,record:record()}]);assert.equal(restored.sourceVersion,7);assert.deepEqual(restored.revision.bindings.filter(b=>b.variant?.sourceAssetId===original),bindings.slice(0,2));assert.equal(restored.snapshot.workspace.nodes[0]!.updatedAt,99);});
 it("recreates a missing ancestor from immutable history, not a guessed folder name",()=>{const removed=planCatalogSourceLifecycle(scope,record(),new Set([original,other]),[]);const current=record(7,{...removed.snapshot.workspace,nodes:removed.snapshot.workspace.nodes.filter(n=>n.id!=="node_public"),expanded:[]},[]);const restored=planCatalogSourceLifecycle(scope,current,empty,[{assetId:original,record:record()}]);assert.deepEqual(restored.snapshot.workspace.nodes.find(n=>n.id==="node_public"),workspace.nodes[1]);});
 it("never overwrites a newer node or uses a renamed ancestor",()=>{const current=saved(trash());for(const nodes of [[...current.snapshot.workspace.nodes,{...workspace.nodes[2]!,id:"new_hero"}],current.snapshot.workspace.nodes.map(n=>n.id==="node_public"?{...n,name:"changed"}:n)]){const occupied={...current,snapshot:{...current.snapshot,workspace:{...current.snapshot.workspace,nodes}}};assert.throws(()=>planCatalogSourceLifecycle(scope,occupied,empty,[{assetId:original,record:record()}]));}});
 it("rejects a foreign receipt or a receipt with no matching original",()=>{const current=saved(trash());assert.throws(()=>planCatalogSourceLifecycle(scope,current,empty,[{assetId:original,record:{...record(),revision:{...record().revision,ownerId:"foreign_owner"}}}]));assert.throws(()=>planCatalogSourceLifecycle(scope,current,empty,[{assetId:"unknown_asset",record:record()}]));});
});

// Exercise the actual source CAS and catalog transaction collector together.
// This adapter simulates database rollback; the PostgreSQL gate is separate.
import {vi} from "vitest";
import type {Prisma} from "@zoeskoul/db";
import {catalogSourceLifecycle} from "./catalogSourceLifecycle";
import {managedBinaryRevisionDigestMetadata} from "./managedBinaryRevisionDigest";
import {managedVariantIdentity} from "./managedBinaryVariantPins";
vi.mock("@zoeskoul/db/zoe-generation-ownership",()=>({tryLockZoeGenerationInTransaction:async()=>true}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({Prisma:{JsonNull:null,TransactionIsolationLevel:{Serializable:"Serializable"}}}));
vi.mock("./zoeAgentCommitOutcome",()=>({}));
vi.mock("./quickSupport",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("./prismaBuildMediaCatalog",()=>({requireWritableMediaProject:async()=>{}}));
const stamp=new Date("2026-12-25T00:00:00.000Z");
function fixture(options:{failCAS?:boolean;busy?:boolean}={}){
 const initial=record();
 let state={version:5,workspace:structuredClone(initial.snapshot.workspace),asset:{id:original,trashedAt:null as Date|null,sourceTrashVersion:null as number|null},history:[initial]};
 const txRun=async(action:"trash"|"restore")=>{
  const next=structuredClone(state);
  const get=(v:number)=>next.history.find(h=>h.revision.sourceVersion===v);
  const pins=(v:number)=>get(v)!.revision.bindings.map(b=>({...scope,sourceVersion:v,variantIdentity:managedVariantIdentity(b),variantSha256:b.sha256}));
  let pendingRevision:ManagedBinaryCommittedRead<WorkspaceStateV2>["revision"]|undefined;
  let pendingSnapshot:WorkspaceStateV2|undefined;
  const tx={
   buildProject:{findFirst:async()=>({id:scope.buildProjectId,stackId:"tanstack-start-v1",codeProject:{id:"code_test",ownerId:scope.ownerId,currentVersion:next.version,language:"web",title:"Test",settings:null,meta:null,visibility:"private",shareToken:null,workspace:next.workspace}})},
   codeProjectRevision:{findUnique:async({where}:{where:{projectId_version:{version:number}}})=>{const h=get(where.projectId_version.version);return h?{snapshot:h.snapshot.workspace,meta:managedBinaryRevisionDigestMetadata(h.revision)}:null;},create:async({data}:{data:{snapshot:WorkspaceStateV2}})=>{pendingSnapshot=data.snapshot;}},
   buildManagedBinaryRevision:{findUnique:async({where}:{where:{buildProjectId_sourceVersion:{sourceVersion:number}}})=>{const h=get(where.buildProjectId_sourceVersion.sourceVersion);return h?{ownerId:scope.ownerId,manifest:h.revision}:null;},create:async({data}:{data:{manifest:typeof initial.revision}})=>{pendingRevision=data.manifest;}},
   buildManagedBinaryVariantPin:{findMany:async({where}:{where:{sourceVersion:number}})=>pins(where.sourceVersion),createMany:async({data}:{data:unknown[]})=>({count:data.length})},
   buildMediaVariant:{findMany:async({where}:{where:{identity:{in:string[]}}})=>bindings.filter(b=>where.identity.in.includes(managedVariantIdentity(b))).map(b=>({...b,...b.variant,identity:managedVariantIdentity(b)}))},
   buildRun:{count:async()=>options.busy?1:0},
   buildMediaAsset:{findMany:async()=>[{id:next.asset.id,sourceTrashVersion:next.asset.sourceTrashVersion}],updateMany:async({data}:{data:Partial<typeof next.asset>})=>{Object.assign(next.asset,data);return {count:1};}},
   codeProject:{updateMany:async({data}:{data:{currentVersion:number;workspace:WorkspaceStateV2}})=>{if(options.failCAS)return {count:0};next.version=data.currentVersion;next.workspace=data.workspace;return {count:1};}},
  } as unknown as Prisma.TransactionClient;
  const lifecycle=catalogSourceLifecycle(tx,scope);
  if(action==="trash")await lifecycle.trash({...scope,id:original,trashedAt:null},{trashedAt:stamp});
  else await lifecycle.restore({...scope,id:original,trashedAt:stamp},{trashedAt:null});
  const version=await lifecycle.finish();
  assert.ok(pendingRevision&&pendingSnapshot);assert.equal(version,next.version);
  next.history.push({kind:"managed",revision:pendingRevision,snapshot:{format:"zoebuild-r2-binary-snapshot-v1",sourceVersion:next.version,workspace:pendingSnapshot}});
  state=next;return version;
 };
 return {run:txRun,state:()=>state};
}
describe("catalog and source lifecycle transaction",()=>{
 it("commits trash and its exact source receipt, then restores both aliases in a new revision",async()=>{const f=fixture();assert.equal(await f.run("trash"),6);assert.equal(f.state().asset.sourceTrashVersion,5);assert.deepEqual(f.state().history[1]!.revision.bindings,[bindings[2]]);assert.equal(await f.run("restore"),7);assert.equal(f.state().asset.trashedAt,null);assert.equal(f.state().asset.sourceTrashVersion,null);assert.equal(f.state().history[2]!.revision.bindings.length,3);assert.deepEqual(f.state().history[0],record());});
 it("rolls back the catalog and receipt when the source CAS fails",async()=>{const f=fixture({failCAS:true});const before=structuredClone(f.state());await assert.rejects(f.run("trash"));assert.deepEqual(f.state(),before);});
 it("refuses to race an active generation without leaving a trash-only mutation",async()=>{const f=fixture({busy:true});const before=structuredClone(f.state());await assert.rejects(f.run("trash"),/BUILD_PROJECT_FILE_SOURCE_BUSY/);assert.deepEqual(f.state(),before);});
});
