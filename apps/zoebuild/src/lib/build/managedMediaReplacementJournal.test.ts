import assert from "node:assert/strict";
import {describe,it,vi} from "vitest";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {managedVariantAssetId} from "./managedBinaryRevision";
import {IMAGE_REPLACEMENT_PROVIDER} from "./managedImageReplacementCommand";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const sourceAssetId=`asset_${"a".repeat(32)}`,replacementAssetId=`asset_${"b".repeat(32)}`;
const command={operationId:"12345678-1234-4234-8234-123456789abc",baseVersion:5,sourceAssetId,replacementAssetId};
const stamp=new Date("2026-12-22T00:00:00.000Z");
const previous={...scope,sourceVersion:5,bindings:[{...scope,nodeId:"node_intro",path:"public/media/intro.mp4",assetId:sourceAssetId,sha256:"a".repeat(64),objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${sourceAssetId}/${"a".repeat(64)}`,mimeType:"video/mp4",byteLength:123}]};
const mocks=vi.hoisted(()=>({transaction:vi.fn(),revision:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:mocks.transaction}}));
vi.mock("./readManagedBinaryRevisionInTransaction",()=>({readManagedBinaryRevisionInTransaction:mocks.revision}));
vi.mock("./prismaBuildMediaCatalog",()=>({requireWritableMediaProject:async()=>{}}));
vi.mock("./projectFileOrganization",()=>({organizeOwnedProjectFileInTransaction:async()=>{throw Error("UNEXPECTED_MUTATION");}}));
function fixture(opts:{oversize?:boolean;foreign?:boolean;wrongMime?:boolean;videoProfile?:boolean;missingProfile?:boolean;nativeFile?:{mimeType:string;extension:string}}={}){
 const mimeType=opts.nativeFile?.mimeType??"video/mp4",extension=opts.nativeFile?.extension??"mp4";
 const profileId="video-mobile-v1",sha256="c".repeat(64),objectKey=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${sourceAssetId}/${"a".repeat(64)}/${profileId}/${sha256}`;
 const prior=opts.videoProfile?{...previous,bindings:[...previous.bindings,{...scope,nodeId:"node_mobile",path:"public/media/mobile.mp4",assetId:managedVariantAssetId(objectKey),sha256,objectKey,mimeType:"video/mp4",byteLength:100,variant:{sourceAssetId,sourceSha256:"a".repeat(64),profileId}}]}:opts.nativeFile?{...previous,bindings:previous.bindings.map(b=>({...b,mimeType,path:`public/media/intro.${extension}`}))}:previous;
 const row={id:replacementAssetId,kind:opts.nativeFile?"file":"video",mimeType:opts.wrongMime?"image/jpeg":mimeType,sha256:"b".repeat(64),displayName:null,originalFileName:`new.${extension}`,folderId:null,updatedAt:stamp};
 const queries:Record<string,unknown>[]=[],creates:unknown[]=[];
 const tx={buildProject:{findFirst:async()=>({stackId:"tanstack-start-v1",codeProject:{currentVersion:5,visibility:"private",shareToken:null}})},
  buildManagedBinaryUploadIntent:{findFirst:async({where}:{where:Record<string,unknown>})=>{assert.equal(where.ownerId,scope.ownerId);assert.equal(where.buildProjectId,scope.buildProjectId);assert.equal(where.state,"committed");return where.assetId===sourceAssetId?{assetId:sourceAssetId,mimeType,sha256:"a".repeat(64),updatedAt:stamp}:null;}},
  buildMediaAsset:{findFirst:async({where}:{where:Record<string,unknown>})=>{assert.equal(where.ownerId,scope.ownerId);assert.equal(where.buildProjectId,scope.buildProjectId);assert.equal(where.trashedAt,null);queries.push(where);return where.id===replacementAssetId&&!opts.foreign&&!(opts.oversize&&where.byteLength)?row:null;},findMany:async({where}:{where:Record<string,unknown>})=>{queries.push(where);return [row];}},
  buildMediaVariant:{findMany:async()=>opts.videoProfile&&!opts.missingProfile?[{profileId}]:[]},
  buildRun:{findFirst:async()=>null,create:async({data}:{data:Record<string,unknown>})=>{creates.push(data);return {...data,errorCode:null};}}};
 mocks.revision.mockResolvedValue({kind:"managed",revision:prior});mocks.transaction.mockImplementation(async(fn:(value:unknown)=>Promise<unknown>)=>fn(tx));
 return {tx,queries,creates};
}
describe("MP4 admission through the existing replacement journal",()=>{
 it("lists exact-format library choices under the canonical source binary budget",async()=>{
  const f=fixture(),{listOwnedImageReplacementCandidates}=await import("./managedImageReplacementJournal");
  const page=await listOwnedImageReplacementCandidates(scope,{sourceAssetId,baseVersion:5},null);
  assert.equal(page.canUpload,true);assert.equal(page.mimeType,"video/mp4");assert.deepEqual(page.items,[{id:replacementAssetId,name:"new.mp4"}]);
  const query=f.queries.at(-1)!;assert.equal(query.kind,"video");assert.equal(query.mimeType,"video/mp4");assert.deepEqual(query.byteLength,{lte:BigInt(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)});assert.equal(Object.hasOwn(query,"OR"),false);assert.equal(query.ownerId,scope.ownerId);assert.equal(query.buildProjectId,scope.buildProjectId);assert.equal(query.trashedAt,null);
 });
 it("queues MP4 in the existing durable journal, without a second provider or payload",async()=>{
  const f=fixture(),{admitOwnedImageReplacementInTransaction}=await import("./managedImageReplacementJournal");
  const result=await admitOwnedImageReplacementInTransaction(f.tx as unknown as Parameters<typeof admitOwnedImageReplacementInTransaction>[0],scope,command);
  assert.equal(result.state,"queued");assert.equal(result.sourceVersion,null);assert.equal(f.creates.length,1);
  const row=f.creates[0] as Record<string,unknown>;assert.equal(row.provider,IMAGE_REPLACEMENT_PROVIDER);assert.equal(row.sourceVersion,5);assert.deepEqual(row.meta,{...command,kind:IMAGE_REPLACEMENT_PROVIDER,ownerId:scope.ownerId,sourceSha256:"a".repeat(64),replacementSha256:"b".repeat(64),sourceUpdatedAt:stamp.toISOString(),replacementUpdatedAt:stamp.toISOString(),attemptId:null});
 });
 it("requires every existing video profile and does not offer the image-only optimizer",async()=>{
  const {listOwnedImageReplacementCandidates,admitOwnedImageReplacementInTransaction}=await import("./managedImageReplacementJournal");
  const f=fixture({videoProfile:true});const page=await listOwnedImageReplacementCandidates(scope,{sourceAssetId,baseVersion:5},null);
  assert.equal(page.canUpload,false);assert.deepEqual(f.queries.at(-1)!.OR,[{AND:[{variants:{some:{profileId:"video-mobile-v1",ownerId:scope.ownerId,buildProjectId:scope.buildProjectId}}}]}]);
  assert.equal((await admitOwnedImageReplacementInTransaction(f.tx as unknown as Parameters<typeof admitOwnedImageReplacementInTransaction>[0],scope,command)).state,"queued");
  const missing=fixture({videoProfile:true,missingProfile:true});await assert.rejects(admitOwnedImageReplacementInTransaction(missing.tx as unknown as Parameters<typeof admitOwnedImageReplacementInTransaction>[0],scope,command),/MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE/);assert.equal(missing.creates.length,0);
 });
 it("rejects oversized, foreign and different-format library originals before journaling",async()=>{
  const {admitOwnedImageReplacementInTransaction}=await import("./managedImageReplacementJournal");
  for(const opts of [{oversize:true},{foreign:true},{wrongMime:true}]){const f=fixture(opts);await assert.rejects(admitOwnedImageReplacementInTransaction(f.tx as unknown as Parameters<typeof admitOwnedImageReplacementInTransaction>[0],scope,command));assert.equal(f.creates.length,0);}
 });
});

it("queues native audio, font and WebM originals in the same journal with exact MIME and size",async()=>{
 const {listOwnedImageReplacementCandidates,admitOwnedImageReplacementInTransaction}=await import("./managedImageReplacementJournal");
 for(const nativeFile of [{mimeType:"audio/mp4",extension:"m4a"},{mimeType:"font/woff2",extension:"woff2"},{mimeType:"video/webm",extension:"webm"}]){
  const f=fixture({nativeFile}),page=await listOwnedImageReplacementCandidates(scope,{sourceAssetId,baseVersion:5},null);
  assert.equal(page.canUpload,true);assert.equal(page.mimeType,nativeFile.mimeType);assert.equal(f.queries.at(-1)!.kind,"file");
  const result=await admitOwnedImageReplacementInTransaction(f.tx as unknown as Parameters<typeof admitOwnedImageReplacementInTransaction>[0],scope,command);
  assert.equal(result.state,"queued");assert.equal((f.creates[0] as Record<string,unknown>).provider,IMAGE_REPLACEMENT_PROVIDER);
  const foreign=fixture({nativeFile,foreign:true});await assert.rejects(admitOwnedImageReplacementInTransaction(foreign.tx as unknown as Parameters<typeof admitOwnedImageReplacementInTransaction>[0],scope,command));assert.equal(foreign.creates.length,0);
 }
});
