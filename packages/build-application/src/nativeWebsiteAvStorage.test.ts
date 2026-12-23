import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {describe,it} from "vitest";
import {NATIVE_AV_MIME_BY_EXTENSION,WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION} from "@zoeskoul/build-contracts";
import {createCloudflareR2PrivateObjectStore} from "./cloudflareR2ObjectStore";

describe("canonical native website asset R2 policy",()=>{
 it("enrolls every canonical AV and passive asset MIME in the immutable original adapter",async()=>{
  const bytes=Uint8Array.of(1,2,3),sha256=createHash("sha256").update(bytes).digest("hex");
  const key=`project-media/owner_test/project_test/asset_test001/${sha256}`;
  const seen:string[]=[];
  // Adapter-only test: actual media decoding is a separate required admission step.
  const store=createCloudflareR2PrivateObjectStore({accountId:"a".repeat(32),bucket:"media-test",accessKeyId:"B".repeat(32),secretAccessKey:"C".repeat(64)},{fetchImpl:(async(_url,init)=>{
   const headers=new Headers(init?.headers);assert.equal(init?.method,"PUT");assert.equal(headers.get("if-none-match"),"*");assert.equal(headers.get("x-amz-content-sha256"),sha256);seen.push(headers.get("content-type")!);return new Response(null,{status:200});
  }) as typeof fetch});
  const mimes=[...new Set([...Object.values(NATIVE_AV_MIME_BY_EXTENSION),...Object.values(WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION)])];
  for(const mimeType of mimes)assert.equal(await store.putIfAbsent({key,bytes,mimeType,sha256}),"created");
  assert.deepEqual(seen,mimes);
  await assert.rejects(store.putIfAbsent({key,bytes,mimeType:"text/html",sha256}),/BUILD_MEDIA_R2_UPLOAD_INVALID/);
  assert.deepEqual(seen,mimes);
 });
});
