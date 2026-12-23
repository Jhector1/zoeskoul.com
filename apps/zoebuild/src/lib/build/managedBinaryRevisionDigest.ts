import {createHash} from "node:crypto";
import type {ManagedBinaryBinding,ManagedBinaryRevision} from "./managedBinaryRevision";

export const MANAGED_BINARY_REVISION_DIGEST_VERSION=2;
const sha=(text:string)=>createHash("sha256").update(text).digest("hex");
const rawDigest=(value:unknown)=>sha(JSON.stringify(value));
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};

/** Hash JSON object keys deterministically, preserving array order and every
 * persisted field. Do not use for the separate CodeProject workspace hash. */
export function managedBinaryRevisionDigest(revision:ManagedBinaryRevision):string {
 return sha(JSON.stringify(revision,(_key,value:unknown)=>{
  if(!value||typeof value!=="object"||Array.isArray(value))return value;
  const entries=Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0);
  return Object.fromEntries(entries);
 }));
}
export function managedBinaryRevisionDigestMetadata(revision:ManagedBinaryRevision){
 return {managedBinaryRevisionDigest:managedBinaryRevisionDigest(revision),managedBinaryRevisionDigestVersion:MANAGED_BINARY_REVISION_DIGEST_VERSION};
}
export function isLegacyManagedBinaryRevisionDigest(meta:unknown):boolean {
 const m=record(meta);
 return !Object.hasOwn(m,"managedBinaryRevisionDigestVersion")&&typeof m.managedBinaryRevisionDigest==="string"&&/^[a-f0-9]{64}$/.test(m.managedBinaryRevisionDigest);
}
export function hasVersionedManagedBinaryRevisionDigest(meta:unknown):boolean {
 return Object.hasOwn(record(meta),"managedBinaryRevisionDigestVersion");
}

// V1 used JSON.stringify on the validated manifest. New bindings came from
// the upload/variant/catalog writers in this field order; retained bindings
// came from the preceding persisted JSONB manifest. Recover only these known
// layouts. Never bless an unknown hash, brute-force permutations or rewrite
// immutable history. Array order and all values remain covered by SHA-256.
const freshKeys=["ownerId","buildProjectId","assetId","objectKey","sha256","mimeType","byteLength","variant","nodeId","path"];
function reorder(binding:ManagedBinaryBinding,keys:readonly string[]){
 const b=record(binding);
 return Object.fromEntries([...new Set([...keys,...Object.keys(b)])].filter(key=>Object.hasOwn(b,key)).map(key=>[key,b[key]]));
}
export function matchesManagedBinaryRevisionDigest(meta:unknown,revision:ManagedBinaryRevision,preceding?:ManagedBinaryRevision):boolean {
 const m=record(meta),expected=m.managedBinaryRevisionDigest;
 if(hasVersionedManagedBinaryRevisionDigest(m))return m.managedBinaryRevisionDigestVersion===MANAGED_BINARY_REVISION_DIGEST_VERSION&&expected===managedBinaryRevisionDigest(revision);
 if(!isLegacyManagedBinaryRevisionDigest(m))return false;
 if(rawDigest(revision)===expected)return true;
 const fresh=(b:ManagedBinaryBinding,reverse:boolean)=>reorder(b,reverse?["buildProjectId","ownerId",...freshKeys.slice(2)]:freshKeys);
 const priorByNode=new Map(preceding?.bindings.map(b=>[b.nodeId,b])??[]);
 for(const reverse of [false,true]){
  const scope=reverse?{buildProjectId:revision.buildProjectId,ownerId:revision.ownerId}:{ownerId:revision.ownerId,buildProjectId:revision.buildProjectId};
  const hash=(bindings:readonly unknown[])=>rawDigest({...revision,...scope,bindings});
  // Explicit top-level order: spreading the original first would retain its
  // insertion order. Preserve any extra fields rather than dropping them.
  const top=(bindings:readonly unknown[])=>rawDigest({...scope,...revision,bindings});
  const allFresh=revision.bindings.map(b=>fresh(b,reverse));
  if(top(allFresh)===expected||hash(allFresh)===expected||top(revision.bindings)===expected)return true;
  if(preceding){
   // Same node and asset means the old staging planner selected its retained
   // binding. The nested variant was normalized by validation on every save.
   const mixed=revision.bindings.map(b=>{
    const prior=priorByNode.get(b.nodeId);
    return prior?.assetId===b.assetId?reorder(b,Object.keys(prior)):fresh(b,reverse);
   });
   if(top(mixed)===expected||hash(mixed)===expected)return true;
  }
 }
 return false;
}
