import assert from "node:assert/strict";
import {describe,it} from "vitest";
import {resolveWorkspaceFileCapability} from "@zoeskoul/code-contracts";
import {NATIVE_AV_MIME_BY_EXTENSION,NATIVE_AV_DECODE_PROFILES,ZOEBUILD_NATIVE_AV_DECODE_LIMITS,detachedNativeAvMime,isNativeAvMime} from "@zoeskoul/build-executor-contracts";
import {validateManagedBinaryPath} from "./managedBinaryRevision";
import {publishedStaticContentType} from "./staticPublishedArtifact";
import {assertZipAvSignature} from "./quickImportAvSignature";

// The editor is intentionally broader than ZoeBuild's managed public asset
// policy. Every admitted native AV format must nevertheless agree with it.
describe("canonical native website AV policy",()=>{
 it("aligns editor capability, saved source, detached transport and static MIME",()=>{
  for(const [ext,mime] of Object.entries(NATIVE_AV_MIME_BY_EXTENSION)){
   const path=`public/media/sample${ext}`;
   assert.equal(resolveWorkspaceFileCapability(path)?.storage,"binary");
   assert.equal(resolveWorkspaceFileCapability(path)?.mimeType,mime);
   assert.equal(detachedNativeAvMime(path),mime);
   assert.equal(validateManagedBinaryPath(path,mime),path);
   assert.equal(publishedStaticContentType(`media/sample${ext.toUpperCase()}`),mime);
   assert.throws(()=>validateManagedBinaryPath(path,"image/png"));
   assert.equal(detachedNativeAvMime(`src/sample${ext}`),undefined);
   assert.throws(()=>validateManagedBinaryPath(`src/sample${ext}`,mime));
   assert.throws(()=>validateManagedBinaryPath(`public/.hidden/sample${ext}`,mime));
  }
 });
 it("requires a decoder profile for every native MIME, with no extra profiles",()=>{
  assert.deepEqual(new Set(Object.values(NATIVE_AV_MIME_BY_EXTENSION)),new Set(Object.keys(NATIVE_AV_DECODE_PROFILES)));
  for(const [mime,profile] of Object.entries(NATIVE_AV_DECODE_PROFILES)){
   assert.equal(detachedNativeAvMime(`public/asset.${profile.ext}`),mime);
   assert.ok(profile.audio.length);
   assert.equal(Boolean(profile.video),mime.startsWith("video/"));
  }
  assert.equal(ZOEBUILD_NATIVE_AV_DECODE_LIMITS.maxAudioSeconds,600);
  assert.equal(ZOEBUILD_NATIVE_AV_DECODE_LIMITS.maxVideoSeconds,120);
 });
 it("rejects unsupported types and malformed signatures instead of defaulting to AAC",()=>{
  const aac=Buffer.alloc(12);aac[0]=0xff;aac[1]=0xf1;
  assert.doesNotThrow(()=>assertZipAvSignature(aac,"audio/aac"));
  for(const mime of ["audio/unknown","text/html","font/woff2"]){
   assert.equal(isNativeAvMime(mime),false);
   assert.throws(()=>assertZipAvSignature(aac,mime));
  }
  for(const mime of new Set(Object.values(NATIVE_AV_MIME_BY_EXTENSION)))assert.throws(()=>assertZipAvSignature(Buffer.alloc(16),mime));
 });
});
