import assert from "node:assert/strict";
import {describe,it} from "vitest";
import {NATIVE_AV_MIME_BY_EXTENSION,WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION,projectFileMimeForName,isWebsiteLibraryFileMime,PROJECT_FILE_MAX_BYTES,parseBuildMediaAsset,buildMediaObjectKey,type BuildMediaAsset} from "@zoeskoul/build-contracts";
import {assertPrivateProjectFile,inspectPrivateProjectFile,ingestPrivateBuildProjectFile,readPrivateBuildMedia,type BuildMediaMetadataRepository,type BuildMediaPrivateObjectStore} from "./projectMediaStorage";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const entries=Object.entries({...NATIVE_AV_MIME_BY_EXTENSION,...WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION}).filter(([,mime])=>mime!=="video/mp4"&&mime!=="application/pdf");
describe("canonical website original library admission",()=>{
 it("derives all bounded library types without changing MP4 or document admission",()=>{
  for(const [ext,mime] of entries){assert.equal(projectFileMimeForName(`file${ext}`),mime);assert.ok(isWebsiteLibraryFileMime(mime));assert.equal(projectFileMimeForName(`../file${ext}`),null);}
  for(const mime of ["video/mp4","image/png","text/html","application/pdf"])assert.equal(isWebsiteLibraryFileMime(mime),false);
  assert.equal(projectFileMimeForName("file.mp4"),null);assert.equal(projectFileMimeForName("file.pdf"),"application/pdf");
 });
 it("requires trusted decoder results before any native storage write",async()=>{
  const bytes=Uint8Array.of(1,2,3);
  for(const [ext,mime] of entries){
   const name=`file${ext}`;
   assert.throws(()=>assertPrivateProjectFile(bytes,name,mime),/BUILD_PROJECT_FILE_INVALID/);
   await assert.rejects(inspectPrivateProjectFile(bytes,name,mime),/BUILD_PROJECT_FILE_INVALID/);
   await assert.rejects(inspectPrivateProjectFile(bytes,name,mime,async()=>({mimeType:"text/plain"})),/BUILD_PROJECT_FILE_INVALID/);
   await assert.rejects(inspectPrivateProjectFile(bytes,name,mime,async()=>{throw Error("decode failed");}),/decode failed/);
   await inspectPrivateProjectFile(bytes,name,mime,async(b,m)=>{assert.deepEqual(b,bytes);assert.equal(m,mime);return {mimeType:m};});
  }
 });
 it("reuses the immutable catalog and object store, with idempotent ready identity",async()=>{
  const rows=new Map<string,BuildMediaAsset>(),objects=new Map<string,Uint8Array>();let reserves=0,puts=0,commits=0;
  const catalog:BuildMediaMetadataRepository={find:async(_s,id)=>rows.get(id)??null,reserve:async(asset)=>{reserves++;return rows.has(asset.id)?"ready":"pending";},commit:async(asset)=>{commits++;rows.set(asset.id,asset);return asset;}};
  const store:BuildMediaPrivateObjectStore={putIfAbsent:async({key,bytes})=>{puts++;objects.set(key,Uint8Array.from(bytes));return "created";},read:async key=>objects.get(key)??null};
  const bytes=Uint8Array.of(1,2,3),input={actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership:{getActiveProjectOwnerId:async()=>scope.ownerId},assetId:`asset_${"a".repeat(32)}`,originalFileName:"font.woff2",mimeType:"font/woff2",bytes,store,catalog};
  await assert.rejects(ingestPrivateBuildProjectFile(input),/BUILD_PROJECT_FILE_INVALID/);assert.deepEqual([reserves,puts,commits],[0,0,0]);
  const asset=await ingestPrivateBuildProjectFile({...input,inspector:async()=>({mimeType:input.mimeType})});
  assert.equal(asset.kind,"file");assert.equal(asset.origin,"uploaded");assert.deepEqual([reserves,puts,commits],[1,1,1]);
  assert.deepEqual(await ingestPrivateBuildProjectFile({...input,inspector:async()=>({mimeType:input.mimeType})}),asset);
  assert.deepEqual([reserves,puts,commits],[2,1,2]);assert.equal(rows.size,1);
  assert.deepEqual((await readPrivateBuildMedia(input,"file"))?.bytes,bytes);
 });
 it("caps website receipts without narrowing historical large document receipts",()=>{
  const id=`asset_${"b".repeat(32)}`,sha256="b".repeat(64);
  const asset={id,scope,kind:"file",origin:"uploaded",visibility:"private",state:"ready",sha256,objectKey:buildMediaObjectKey(scope,id,sha256),mimeType:"audio/mp4",originalFileName:"audio.m4a",byteLength:PROJECT_FILE_MAX_BYTES,width:null,height:null,durationMs:null,altText:null,providerId:null,modelId:null};
  assert.equal(parseBuildMediaAsset(asset,scope).byteLength,PROJECT_FILE_MAX_BYTES);
  assert.throws(()=>parseBuildMediaAsset({...asset,byteLength:PROJECT_FILE_MAX_BYTES+1},scope),/BUILD_MEDIA_SIZE_INVALID/);
  assert.equal(parseBuildMediaAsset({...asset,byteLength:PROJECT_FILE_MAX_BYTES+1,mimeType:"application/pdf",originalFileName:"doc.pdf"},scope).byteLength,PROJECT_FILE_MAX_BYTES+1);
 });
});
