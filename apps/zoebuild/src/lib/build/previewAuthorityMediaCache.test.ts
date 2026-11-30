import {describe,it,expect,vi} from "vitest";
import {createPreviewAuthorityMediaCache} from "./previewAuthorityMediaCache";
const scope={ownerId:"owner",buildProjectId:"project",sourceVersion:60};
describe("verified immutable bytes, never cached authority",()=>{
 it("fresh read seeds only after full verification; attest gets isolated copies",async()=>{
   const cache=createPreviewAuthorityMediaCache();const fetch=vi.fn(async()=>Uint8Array.of(1,2));
   const read=cache.begin(scope,"read",fetch);await read.readObject("asset");
   await cache.begin(scope,"attest",fetch).readObject("asset");expect(fetch).toHaveBeenCalledTimes(2);
   read.commitVerifiedRead();const a=await cache.begin(scope,"attest",fetch).readObject("asset");a![0]=99;
   expect(await cache.begin(scope,"attest",fetch).readObject("asset")).toEqual(Uint8Array.of(1,2));
   expect(fetch).toHaveBeenCalledTimes(2);
   await cache.begin(scope,"read",fetch).readObject("asset");expect(fetch).toHaveBeenCalledTimes(3);
 });
 it("never shares bytes across owners, projects or versions and expires without sliding TTL",async()=>{
   let now=0;const cache=createPreviewAuthorityMediaCache({now:()=>now,ttlMs:10});
   const fetch=vi.fn(async()=>Uint8Array.of(1));const read=cache.begin(scope,"read",fetch);await read.readObject("asset");read.commitVerifiedRead();
   for(const changed of [{...scope,ownerId:"other"},{...scope,buildProjectId:"other"},{...scope,sourceVersion:61}])await cache.begin(changed,"attest",fetch).readObject("asset");
   now=9;await cache.begin(scope,"attest",fetch).readObject("asset");expect(fetch).toHaveBeenCalledTimes(4);
   now=10;await cache.begin(scope,"attest",fetch).readObject("asset");expect(fetch).toHaveBeenCalledTimes(5);
 });
 it("invalidates old bytes when a fresh read fails",async()=>{
   const cache=createPreviewAuthorityMediaCache();const fetch=vi.fn(async()=>Uint8Array.of(1));
   const read=cache.begin(scope,"read",fetch);await read.readObject("asset");read.commitVerifiedRead();
   const missing=vi.fn(async()=>null);await cache.begin(scope,"read",missing).readObject("asset");
   expect(await cache.begin(scope,"attest",missing).readObject("asset")).toBeNull();expect(missing).toHaveBeenCalledTimes(2);
 });
 it("bounds retained bytes and does not cache missing objects",async()=>{
   const cache=createPreviewAuthorityMediaCache({maxBytes:2,maxEntries:1});
   const fetch=vi.fn(async(key:string)=>key==="missing"?null:Uint8Array.of(1,2));
   for(const key of ["a","b","missing"]){const read=cache.begin(scope,"read",fetch);await read.readObject(key);read.commitVerifiedRead();}
   await cache.begin(scope,"attest",fetch).readObject("b");expect(fetch).toHaveBeenCalledTimes(3);
   await cache.begin(scope,"attest",fetch).readObject("a");await cache.begin(scope,"attest",fetch).readObject("missing");expect(fetch).toHaveBeenCalledTimes(5);
 });
 it("seeds an attest-only miss only after verification, with no sliding TTL",async()=>{
   let now=0;const cache=createPreviewAuthorityMediaCache({now:()=>now,ttlMs:60,attestTtlMs:10});
   const fetch=vi.fn(async()=>Uint8Array.of(7));
   const first=cache.begin(scope,"attest",fetch);await first.readObject("asset");
   await cache.begin(scope,"attest",fetch).readObject("asset");expect(fetch).toHaveBeenCalledTimes(2);
   first.commitVerifiedRead();now=9;
   const next=cache.begin(scope,"attest",fetch);const bytes=await next.readObject("asset");bytes![0]=99;
   next.commitVerifiedRead();expect(next.stats().cacheHits).toBe(1);
   expect(await cache.begin(scope,"attest",fetch).readObject("asset")).toEqual(Uint8Array.of(7));
   now=10;await cache.begin(scope,"attest",fetch).readObject("asset");expect(fetch).toHaveBeenCalledTimes(3);
 });
 it("does not seed an attest miss after the short window or a concurrent fresh read",async()=>{
   let now=0;const cache=createPreviewAuthorityMediaCache({now:()=>now,attestTtlMs:10});
   const fetch=vi.fn(async()=>Uint8Array.of(7));
   const first=cache.begin(scope,"attest",fetch);await first.readObject("asset");now=10;first.commitVerifiedRead();
   const second=cache.begin(scope,"attest",fetch);await second.readObject("asset");
   const missing=vi.fn(async()=>null);await cache.begin(scope,"read",missing).readObject("asset");
   second.commitVerifiedRead();expect(await cache.begin(scope,"attest",missing).readObject("asset")).toBeNull();
   expect(missing).toHaveBeenCalledTimes(2);expect(fetch).toHaveBeenCalledTimes(2);
 });
 it("keeps attest-seeded bytes strictly owner, project and revision scoped",async()=>{
   const cache=createPreviewAuthorityMediaCache();const fetch=vi.fn(async()=>Uint8Array.of(7));
   const first=cache.begin(scope,"attest",fetch);await first.readObject("asset");first.commitVerifiedRead();
   for(const changed of [{...scope,ownerId:"other"},{...scope,buildProjectId:"other"},{...scope,sourceVersion:61}])await cache.begin(changed,"attest",fetch).readObject("asset");
   expect(fetch).toHaveBeenCalledTimes(4);
   await cache.begin(scope,"read",fetch).readObject("asset");expect(fetch).toHaveBeenCalledTimes(5);
 });
});
