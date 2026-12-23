import {createHash} from "node:crypto";
import {describe,it,expect} from "vitest";
import type {ManagedBinaryBinding,ManagedBinaryRevision} from "./managedBinaryRevision";
import {managedBinaryRevisionDigest,managedBinaryRevisionDigestMetadata,matchesManagedBinaryRevisionDigest} from "./managedBinaryRevisionDigest";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const binding=(nodeId:string,assetId:string):ManagedBinaryBinding=>({...scope,assetId,objectKey:`key/${assetId}`,sha256:"a".repeat(64),mimeType:"image/webp",byteLength:24,variant:{sourceAssetId:assetId,sourceSha256:"b".repeat(64),profileId:"image-card-v1"},nodeId,path:`public/${nodeId}.webp`});
const fresh={...scope,sourceVersion:3,bindings:[binding("node_a","asset_a"),binding("node_b","asset_b")]};
const legacy=(r:ManagedBinaryRevision)=>({managedBinaryRevisionDigest:createHash("sha256").update(JSON.stringify(r)).digest("hex")});
function jsonb<T>(value:T):T{return JSON.parse(JSON.stringify(value,(_k,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.length-b.length||(a<b?-1:a>b?1:0))):v));}
// The existing validator normalizes the variant subobject on reads.
function read(r:ManagedBinaryRevision):ManagedBinaryRevision{return {...scope,sourceVersion:r.sourceVersion,bindings:jsonb(r).bindings.map(b=>({...b,variant:b.variant?{sourceAssetId:b.variant.sourceAssetId,sourceSha256:b.variant.sourceSha256,profileId:b.variant.profileId}:undefined,nodeId:b.nodeId,path:b.path}))};}
describe("managed revision digest compatibility",()=>{
 it("preserves canonical hashes through nested object reorder, not array reorder or content changes",()=>{
  const meta=managedBinaryRevisionDigestMetadata(fresh);
  expect(managedBinaryRevisionDigest(jsonb(fresh))).toBe(meta.managedBinaryRevisionDigest);
  expect(matchesManagedBinaryRevisionDigest(meta,read(fresh))).toBe(true);
  expect(matchesManagedBinaryRevisionDigest(meta,{...fresh,bindings:[...fresh.bindings].reverse()})).toBe(false);
  expect(matchesManagedBinaryRevisionDigest(meta,{...fresh,bindings:[{...fresh.bindings[0]!,path:"public/other.webp"},fresh.bindings[1]!]})).toBe(false);
  expect(matchesManagedBinaryRevisionDigest({...meta,managedBinaryRevisionDigestVersion:99},fresh)).toBe(false);
  expect(matchesManagedBinaryRevisionDigest({...meta,managedBinaryRevisionDigestVersion:null},fresh)).toBe(false);
 });
 it("recovers the exact digest from known fresh and retained legacy layouts",()=>{
  expect(matchesManagedBinaryRevisionDigest(legacy(fresh),read(fresh))).toBe(true);
  const older=read({...fresh,sourceVersion:2,bindings:[fresh.bindings[0]!]});
  const mixed={...fresh,bindings:[older.bindings[0]!,fresh.bindings[1]!]};
  expect(matchesManagedBinaryRevisionDigest(legacy(mixed),read(mixed),older)).toBe(true);
  expect(matchesManagedBinaryRevisionDigest(legacy(mixed),{...read(mixed),bindings:[{...read(mixed).bindings[0]!,byteLength:25},read(mixed).bindings[1]!]},older)).toBe(false);
 });
 it("never accepts malformed or unknown legacy hashes",()=>{
  for(const value of [null,"bad","0".repeat(64)])expect(matchesManagedBinaryRevisionDigest({managedBinaryRevisionDigest:value},read(fresh))).toBe(false);
 });
});
