import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "vitest";
import {VerifiedHostedBundle,readVerifiedHostedBundle,matchesHostedBundle,snapshotHostedBundle,streamHostedBundle} from "./verifiedHostedBundle";
import {encodeFencedOperation,encodeFencedOperationHeader} from "./hostedFencedProtocol";
import {frameHostedDependencyStream} from "./hostedDependencyFrame";
import { ZOEBUILD_HOSTING_LIMITS } from "@zoeskoul/build-executor-contracts";
const bytes=Buffer.alloc(3*65536+17,19),digest=createHash("sha256").update(bytes).digest("hex");
const key=`published-artifacts/owner-123/project-123/1/${"a".repeat(64)}/${digest}`;
const op={operationId:"operation-123",projectId:"project-123",expectedGeneration:0n,action:"publish" as const,target:{deploymentId:"deployment-123",sourceVersion:1,artifactHash:"a".repeat(64),objectSha256:digest}};
const signal=()=>new AbortController().signal;
const dependency=()=>Promise.resolve(new Response("dependency-fixture",{headers:{"content-type":"application/vnd.zoebuild.dependency-tree-v1"}}));
function fixture(){let value:Uint8Array=bytes,reads=0,closed=0;return {set(v:Uint8Array){value=v;},get reads(){return reads;},get closed(){return closed;},store:{read:async()=>{throw Error("buffered read forbidden");},async *readChunks(k:string,s?:AbortSignal){assert.equal(k,key);reads++;try{for(let off=0;off<value.length;off+=90000){if(s?.aborted)throw Error("aborted");yield value.subarray(off,off+90000);}}finally{closed++;}}}};}
async function collect(stream:AsyncIterable<Uint8Array>){const chunks:Uint8Array[]=[];for await(const chunk of stream)chunks.push(chunk);return Buffer.concat(chunks);}
test("preverifies and streams exact V1 prepare and commit bytes, no buffered read",async()=>{
 const f=fixture(),bundle=await readVerifiedHostedBundle(f.store,key,digest);assert.ok(bundle&&VerifiedHostedBundle.is(bundle));
 assert.equal(bundle.byteLength,bytes.length);assert.equal(snapshotHostedBundle(bundle),bundle);assert.ok(matchesHostedBundle(bundle,digest));assert.equal(f.reads,1);
 const header=encodeFencedOperationHeader(op,bundle),old=encodeFencedOperation(op,bytes);
 assert.deepEqual(Buffer.concat([header,await collect(streamHostedBundle(bundle,signal()))]),old);
 assert.deepEqual(await collect(frameHostedDependencyStream(header,bundle,dependency,signal())),Buffer.concat([Buffer.from(`ZBHOST1\n${bytes.length}\n`),old,Buffer.from("dependency-fixture")]));assert.equal(f.reads,3);assert.equal(f.closed,3);
});
test("retained object corruption, truncation and trailing bytes never deliver a complete body",async()=>{
 for(const altered of [Buffer.alloc(bytes.length,20),bytes.subarray(0,bytes.length-1),Buffer.concat([bytes,Buffer.of(0)])]){
  const f=fixture(),bundle=await VerifiedHostedBundle.read(f.store,key,digest);f.set(altered);let sent=0;
  await assert.rejects(async()=>{for await(const chunk of bundle.chunks(signal())){assert.ok(chunk.length<=65536);sent+=chunk.length;}},/HOSTED_BUNDLE_INTEGRITY_INVALID/);
  assert.ok(sent<bytes.length);assert.equal(f.closed,2);
 }
});
test("rejects corrupt, empty and oversized preverification before dispatch",async()=>{
 for(const altered of [Buffer.alloc(bytes.length,0),Buffer.alloc(0),Buffer.alloc(ZOEBUILD_HOSTING_LIMITS.publicationObjectBytes+1)]){const f=fixture();f.set(altered);await assert.rejects(VerifiedHostedBundle.read(f.store,key,digest),/HOSTED_BUNDLE_INTEGRITY_INVALID/);assert.equal(f.closed,1);}
});
test("aborted or stopped stream cancels the underlying reader and cannot complete",async()=>{
 const f=fixture(),bundle=await VerifiedHostedBundle.read(f.store,key,digest),stop=new AbortController(),it=bundle.chunks(stop.signal);
 assert.equal((await it.next()).done,false);stop.abort();await assert.rejects(it.next());assert.equal(f.closed,2);
 const again=bundle.chunks(signal());await again.next();await again.return(undefined);assert.equal(f.closed,3);
});
test("legacy bytes retain digest checks and forged proof objects are not accepted",async()=>{
 const value=await readVerifiedHostedBundle({read:async()=>bytes},key,digest);assert.equal(value,bytes);
 await assert.rejects(readVerifiedHostedBundle({read:async()=>Buffer.of(1)},key,digest));
 const forged=Object.assign(Object.create(VerifiedHostedBundle.prototype),{byteLength:bytes.length,sha256:digest});assert.equal(matchesHostedBundle(forged,digest),false);
 assert.throws(()=>encodeFencedOperationHeader(op,forged));assert.throws(()=>encodeFencedOperationHeader({...op,action:"rollback"},bytes));
});
