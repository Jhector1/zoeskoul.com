import {createHash} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import type {ProductionBuildJobRequestV1,TanstackWorkerBuildExecutionResponseV1} from "@zoeskoul/build-executor-contracts";
vi.mock("server-only",()=>({}));
import {stageTanstackPublishArtifact} from "./tanstackPublishArtifact";
import {PUBLISH_UPLOAD_CHUNK_BYTES,type PublishBundleChunkUpload} from "@zoeskoul/build-application";
const sha=(v:string|Uint8Array)=>createHash("sha256").update(v).digest("hex");
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project_test",sourceVersion:4,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"src/index.ts",content:"private-source"},{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: 9"}]};
function fixture(){
 const rows=[{path:"client/a.js",text:"client"},{path:"server/server.js",text:"server"},{path:"server/z-chunk.js",text:"{}"}];
 const hash=createHash("sha256");let totalBytes=0;
 const files=rows.map(({path,text})=>{const b=Buffer.from(text);totalBytes+=b.length;hash.update(path).update("\0").update(b).update("\0");return {path,encoding:"base64" as const,data:b.toString("base64")}});
 const artifactSha256=hash.digest("hex");const snapshotSha256=sha(JSON.stringify({files:request.files,binaryFiles:[]}));
 const execution:TanstackWorkerBuildExecutionResponseV1={ok:true,result:{protocolVersion:1,operation:"production-build",buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,snapshotSha256,runtimeSmoke:{state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2},runtimeDependencies:{format:"zoebuild-dependency-tree-v1",layerKey:"a".repeat(64),runtimeImageId:"sha256:"+"b".repeat(64),packageSha256:sha("{}"),lockSha256:sha("lockfileVersion: 9"),snapshotSha256,artifactSha256,treeSha256:"c".repeat(64),treeBytes:12,treeEntries:2},artifact:{type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:artifactSha256,totalBytes,files}}};
 const objects=new Map<string,Uint8Array>();
 const store={putIfAbsent:vi.fn(async(i:{key:string;bytes:Uint8Array})=>{if(objects.has(i.key))return "already-exists" as const;objects.set(i.key,Uint8Array.from(i.bytes));return "created" as const}),read:vi.fn(async(k:string)=>objects.get(k)??null)};
 return {input:{ownerId:"owner_test",request,execution,store},objects,store,execution};
}
describe("private TanStack publish artifact handoff",()=>{
 it("streams the exact legacy JSON including escaped paths, empty files and multi-chunk data",async()=>{
   const f=fixture(), artifact=f.execution.result.artifact;
   const large=Buffer.alloc(PUBLISH_UPLOAD_CHUNK_BYTES*2+1,17);
   const files=[{path:'client/a "é".js',encoding:"base64" as const,data:large.toString("base64")},
     {path:"client/empty",encoding:"base64" as const,data:""},...artifact.files.filter(file=>file.path.startsWith("server/"))];
   files.sort((a,b)=>a.path.localeCompare(b.path,"en"));
   const hash=createHash("sha256");let totalBytes=0;
   for(const file of files){const bytes=Buffer.from(file.data,"base64");totalBytes+=bytes.length;hash.update(file.path).update("\0").update(bytes).update("\0");}
   const artifactSha256=hash.digest("hex"), execution={...f.execution,result:{...f.execution.result,artifact:{...artifact,files,totalBytes,sha256:artifactSha256},runtimeSmoke:{...f.execution.result.runtimeSmoke!,artifactSha256},runtimeDependencies:{...f.execution.result.runtimeDependencies!,artifactSha256}}};
   const expected=await stageTanstackPublishArtifact({...f.input,execution});
   const expectedBytes=f.objects.get(expected.objectKey)!;
   const legacy=Buffer.from(JSON.stringify({kind:"node-server-bundle-v1",buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,snapshotSha256:execution.result.snapshotSha256,runtimeDependencies:execution.result.runtimeDependencies,artifact:execution.result.artifact}));
   expect(Buffer.from(expectedBytes).equals(legacy)).toBe(true);
   f.store.putIfAbsent.mockClear();f.store.read.mockClear();
   const putChunksIfAbsent=vi.fn(async(input:PublishBundleChunkUpload)=>{
     const chunks=Array.from(input.chunks);expect(chunks.every(c=>c.byteLength<=PUBLISH_UPLOAD_CHUNK_BYTES)).toBe(true);
     const bytes=Buffer.concat(chunks);expect(bytes.length).toBe(input.byteLength);expect(sha(bytes)).toBe(input.sha256);
     expect(bytes.equals(expectedBytes)).toBe(true);
     return "already-exists" as const;
   });
   const readChunks=async function*(){yield expectedBytes;};
   expect(await stageTanstackPublishArtifact({...f.input,execution,store:{...f.store,putChunksIfAbsent,readChunks}})).toEqual(expected);
   expect(f.store.putIfAbsent).not.toHaveBeenCalled();expect(f.store.read).not.toHaveBeenCalled();
   expect(putChunksIfAbsent).toHaveBeenCalledOnce();
   await expect(stageTanstackPublishArtifact({...f.input,execution,store:{...f.store,putChunksIfAbsent,readChunks:async function*(){yield new Uint8Array(expectedBytes.length);}}})).rejects.toThrow("BUILD_PUBLISH_ARTIFACT_INVALID");
   putChunksIfAbsent.mockClear();
   await expect(stageTanstackPublishArtifact({...f.input,execution,store:{...f.store,putChunksIfAbsent}})).rejects.toThrow("BUILD_PUBLISH_ARTIFACT_INVALID");
   expect(putChunksIfAbsent).not.toHaveBeenCalled();
 });
 it("reserves serialized bytes before upload and retains the hold on failed verification",async()=>{
   const f=fixture(),settle=vi.fn(async()=>{}),reserveStorage=vi.fn(async(_key:string,_bytes:number)=>settle);
   const ref=await stageTanstackPublishArtifact({...f.input,reserveStorage});
   expect(reserveStorage).toHaveBeenCalledWith(ref.objectKey,f.objects.get(ref.objectKey)!.byteLength);
   expect(reserveStorage).toHaveBeenCalledBefore(f.store.putIfAbsent);
   expect(f.store.read).toHaveBeenCalledBefore(settle);
   f.store.read.mockResolvedValue(null);
   await expect(stageTanstackPublishArtifact({...f.input,reserveStorage})).rejects.toThrow();
   expect(settle).toHaveBeenCalledTimes(1);
 });
 it("stages exact compiled bytes and reuses the same immutable key",async()=>{const f=fixture();const a=await stageTanstackPublishArtifact(f.input);const b=await stageTanstackPublishArtifact(f.input);expect(a).toEqual(b);expect(a.objectKey).toBe(`published-artifacts/owner_test/project_test/4/${a.artifactSha256}/${a.objectSha256}`);expect(f.objects.size).toBe(1);expect(sha(f.objects.get(a.objectKey)!)).toBe(a.objectSha256);expect(Buffer.from(f.objects.get(a.objectKey)!).toString()).not.toContain("private-source");expect(a).not.toHaveProperty("publicUrl");});
 it("binds exact dependencies and refuses missing, altered or path-bearing receipts before storage",async()=>{const f=fixture();const a=await stageTanstackPublishArtifact(f.input);const raw=JSON.parse(Buffer.from(f.objects.get(a.objectKey)!).toString());expect(raw.runtimeDependencies).toEqual(f.execution.result.runtimeDependencies);f.store.putIfAbsent.mockClear();for(const runtimeDependencies of [undefined,{...f.execution.result.runtimeDependencies,lockSha256:"0".repeat(64)},{...f.execution.result.runtimeDependencies,path:"/host"}]){await expect(stageTanstackPublishArtifact({...f.input,execution:{...f.execution,result:{...f.execution.result,runtimeDependencies}}} as typeof f.input)).rejects.toThrow();}expect(f.store.putIfAbsent).not.toHaveBeenCalled();});
 it("rejects wrong or absent snapshot before writing",async()=>{for(const snapshotSha256 of [undefined,"0".repeat(64)]){const f=fixture();await expect(stageTanstackPublishArtifact({...f.input,execution:{...f.execution,result:{...f.execution.result,snapshotSha256}}})).rejects.toThrow();expect(f.store.putIfAbsent).not.toHaveBeenCalled();}});
 it("rejects tampered artifact and invalid owner",async()=>{const f=fixture();await expect(stageTanstackPublishArtifact({...f.input,ownerId:"../owner"})).rejects.toThrow();await expect(stageTanstackPublishArtifact({...f.input,execution:{...f.execution,result:{...f.execution.result,artifact:{...f.execution.result.artifact,sha256:"0".repeat(64)}}}})).rejects.toThrow();expect(f.store.putIfAbsent).not.toHaveBeenCalled();});
 it("verifies streamed readback without the full-buffer read and preserves identity",async()=>{
   const f=fixture();const expected=await stageTanstackPublishArtifact(f.input);f.store.read.mockClear();
   const readChunks=async function*(key:string){const bytes=f.objects.get(key)!;for(let i=0;i<bytes.length;i+=7)yield bytes.subarray(i,i+7);};
   expect(await stageTanstackPublishArtifact({...f.input,store:{...f.store,readChunks}})).toEqual(expected);expect(f.store.read).not.toHaveBeenCalled();
   for(const bad of [new Uint8Array(),Uint8Array.from([1]),new Uint8Array(f.objects.get(expected.objectKey)!.length+1)]){
     await expect(stageTanstackPublishArtifact({...f.input,store:{...f.store,readChunks:async function*(){yield bad;}}})).rejects.toThrow("BUILD_PUBLISH_ARTIFACT_INVALID");
   }
 });
 it("fails closed on missing or corrupt readback",async()=>{for(const bytes of [null,Uint8Array.from([1])]){const f=fixture();f.store.read.mockResolvedValue(bytes);await expect(stageTanstackPublishArtifact(f.input)).rejects.toThrow();}});
});
