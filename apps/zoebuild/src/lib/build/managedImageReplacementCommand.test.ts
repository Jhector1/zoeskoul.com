import assert from "node:assert/strict";
import {describe,it} from "vitest";
import {replacementMediaKind,supportsOriginalMediaReplacement,IMAGE_REPLACEMENT_PROVIDER,parseImageReplacementCommand,parseImageReplacementRecord,sameImageReplacementCommand} from "./managedImageReplacementCommand";
import {parseExplicitProjectFileCommand} from "./zoeProjectFileCommandContract";
const command={operationId:"12345678-1234-4234-8234-123456789abc",baseVersion:5,sourceAssetId:`asset_${"a".repeat(32)}`,replacementAssetId:`asset_${"b".repeat(32)}`};
const record={...command,kind:IMAGE_REPLACEMENT_PROVIDER,ownerId:"owner_test",sourceSha256:"a".repeat(64),replacementSha256:"b".repeat(64),sourceUpdatedAt:"2026-12-14T12:00:00.000Z",replacementUpdatedAt:"2026-12-14T12:00:00.000Z",attemptId:null};
describe("durable image replacement command boundary",()=>{
 it("admits only exact byte-free command identity",()=>{assert.deepEqual(parseImageReplacementCommand(command),command);for(const bad of [{...command,bytes:"anything"},{...command,ownerId:"owner_test"},{...command,baseVersion:0},{...command,baseVersion:2147483647},{...command,operationId:"wrong"},{...command,replacementAssetId:command.sourceAssetId}])assert.equal(parseImageReplacementCommand(bad),null);});
 it("checks durable binding and rejects malformed attempt or digest",()=>{assert.deepEqual(parseImageReplacementRecord(record),record);for(const bad of [{...record,attemptId:"foreign"},{...record,replacementSha256:record.sourceSha256},{...record,sourceUpdatedAt:"invalid"},{...record,kind:"other"},{...record,extra:true}])assert.equal(parseImageReplacementRecord(bad),null);});
 it("accepts a support session binding only from the server journal",()=>{
  const supportSessionHash="d".repeat(64);
  assert.equal(parseImageReplacementCommand({...command,supportSessionHash}),null);
  assert.equal(parseImageReplacementRecord({...record,supportSessionHash:"invalid"}),null);
  assert.deepEqual(parseImageReplacementRecord({...record,supportSessionHash}),{...record,supportSessionHash});
 });
 it("replay identity includes both assets and the saved base",()=>{assert.ok(sameImageReplacementCommand(command,{...command}));assert.ok(!sameImageReplacementCommand(command,{...command,baseVersion:6}));assert.ok(!sameImageReplacementCommand(command,{...command,replacementAssetId:`asset_${"c".repeat(32)}`}));});
 it("Zoé accepts only an exact explicit image-replacement command",()=>{assert.deepEqual(parseExplicitProjectFileCommand('Replace image "Images/hero.png" with "Images/new.png"'),{action:"replaceImage",path:"Images/hero.png",replacementPath:"Images/new.png"});for(const bad of ['Replace image "../hero.png" with "new.png"','Replace image "hero.png" with "hero.png"','Replace image "*.png" with "new.png"','What if I replace image "hero.png" with "new.png"?','Replace image "hero.png" with "new.png" and publish'])assert.equal(parseExplicitProjectFileCommand(bad),null);});
});

it("accepts explicit source paths only for durable image replacement",()=>{
 assert.deepEqual(parseExplicitProjectFileCommand('Replace image "source:public/media/hero.jpg" with "Images/new.jpg"'),{action:"replaceImage",path:"source:public/media/hero.jpg",replacementPath:"Images/new.jpg"});
 for(const text of ['Replace image "source:../hero.jpg" with "new.jpg"','Replace image "source:src/hero.jpg" with "new.jpg"','Replace image "source:public/../hero.jpg" with "new.jpg"','Replace image "hero.jpg" with "source:public/new.jpg"','Delete file "source:public/hero.jpg"'])assert.equal(parseExplicitProjectFileCommand(text),null);
});

it("shares the same original replacement capabilities and admits exact agent commands",()=>{
 for(const mime of ["image/png","image/jpeg","image/webp","video/mp4","application/pdf","image/gif","audio/mp4","video/webm","font/woff2"])assert.ok(supportsOriginalMediaReplacement(mime));
 for(const mime of ["image/avif","text/html"])assert.equal(supportsOriginalMediaReplacement(mime),false);
 assert.equal(replacementMediaKind("image/avif"),"image");assert.equal(replacementMediaKind("video/mp4"),"video");assert.equal(replacementMediaKind("audio/mp4"),"file");
 assert.deepEqual(parseExplicitProjectFileCommand('Replace video "source:public/media/intro.mp4" with "Videos/new.mp4"'),{action:"replaceVideo",path:"source:public/media/intro.mp4",replacementPath:"Videos/new.mp4"});
 for(const text of ['Replace video "source:public/../intro.mp4" with "new.mp4"','Replace video "intro.mp4" with "intro.mp4"','Replace video "intro.mp4" with "new.mp4" and publish','Replace video "*.mp4" with "new.mp4"','Replace video "intro.mp4" with "source:public/new.mp4"'])assert.equal(parseExplicitProjectFileCommand(text),null);
});

it("routes exact native file replacement to the same durable command",()=>{
 assert.deepEqual(parseExplicitProjectFileCommand('Replace file "source:public/media/music.m4a" with "Audio/new.m4a"'),{action:"replaceFile",path:"source:public/media/music.m4a",replacementPath:"Audio/new.m4a"});
 for(const text of ['Replace file "source:public/../music.m4a" with "new.m4a"','Replace file "music.m4a" with "source:public/new.m4a"','Replace file "music.m4a" with "music.m4a"','Replace file "music.m4a" with "new.m4a" and publish'])assert.equal(parseExplicitProjectFileCommand(text),null);
});
