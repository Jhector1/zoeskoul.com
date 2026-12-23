import assert from "node:assert/strict";
import {describe,it,vi} from "vitest";
import {NATIVE_AV_MIME_BY_EXTENSION,WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION} from "@zoeskoul/build-executor-contracts";
import {projectFileMimeForName,PROJECT_FILE_MAX_BYTES} from "@zoeskoul/build-application/project-file-types";
import {multipartOriginalMime} from "./originalMultipartPolicy";
import {multipartAdmission} from "./durableOriginalMultipart";
import {replacementMediaKind,supportsOriginalMediaReplacement} from "./managedImageReplacementCommand";
import {inspectWebsiteLibraryFile} from "./inspectWebsiteLibraryFile";
import {websitePassiveAssetFixtures} from "./websitePassiveAssetFixtures.testdata";
vi.mock("server-only",()=>({}));
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
describe("native website file library parity",()=>{
 it("aligns upload selection, multipart admission and replacement capabilities at exact boundaries",()=>{
  for(const [ext,mime] of Object.entries({...NATIVE_AV_MIME_BY_EXTENSION,...WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION})){
   if(mime==="video/mp4"||mime==="application/pdf")continue;
   const name=`asset${ext}`,request={requestId:"12345678-1234-4234-8234-123456789abc",name,mimeType:mime,byteLength:PROJECT_FILE_MAX_BYTES,folderId:null,sha256:"a".repeat(64)};
   assert.equal(projectFileMimeForName(name),mime);assert.equal(multipartOriginalMime(name,request.byteLength),mime);assert.equal(multipartAdmission(scope,request).kind,"file");
   assert.equal(replacementMediaKind(mime),"file");assert.ok(supportsOriginalMediaReplacement(mime));
   assert.equal(multipartOriginalMime(name,request.byteLength+1),null);assert.throws(()=>multipartAdmission(scope,{...request,byteLength:request.byteLength+1}));
   assert.throws(()=>multipartAdmission(scope,{...request,mimeType:"text/plain"}));
  }
 });
 it("runs the same structural and bounded GIF inspectors as FullIDE",async()=>{
  for(const [ext,data] of Object.entries(websitePassiveAssetFixtures)){
   if(ext==="pdf")continue; // PDF retains the existing private document lane.
   const mime=projectFileMimeForName(`asset.${ext}`)!;
   assert.deepEqual(await inspectWebsiteLibraryFile(Buffer.from(data,"base64"),mime),{mimeType:mime});
   await assert.rejects(inspectWebsiteLibraryFile(Buffer.alloc(16),mime),/BUILD_PROJECT_FILE_INVALID/);
  }
 });
 it("runs the actual AV inspector for a valid short PCM WAV and rejects malformed bytes",async()=>{
  const rate=8000,samples=800,bytes=Buffer.alloc(44+samples*2);
  bytes.write("RIFF",0);bytes.writeUInt32LE(bytes.length-8,4);bytes.write("WAVEfmt ",8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write("data",36);bytes.writeUInt32LE(samples*2,40);
  assert.deepEqual(await inspectWebsiteLibraryFile(bytes,"audio/wav"),{mimeType:"audio/wav"});
  await assert.rejects(inspectWebsiteLibraryFile(bytes,"audio/mp4"),/BUILD_PROJECT_FILE_INVALID/);
 },30000);
});
