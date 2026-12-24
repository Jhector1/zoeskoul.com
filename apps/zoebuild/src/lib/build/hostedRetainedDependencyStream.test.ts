import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {afterEach,beforeEach,test,vi} from "vitest";
import {authorizeDependencyExport} from "../../../../runner/src/services/build/runtimeDependencyExport";
const h=vi.hoisted(()=>({open:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({openRunnerRuntimeDependencyStream:h.open}));
import {mintHostedDependencyExportTicket,retainedHostedDependencySource} from "./hostedRetainedDependencyStream";
const sha=(value:string|Uint8Array)=>createHash("sha256").update(value).digest("hex");
const ownerId="owner-one",actorKey="u:"+ "a".repeat(64),projectId="project-one",sourceVersion=7;
const request={protocolVersion:1 as const,operation:"production-build" as const,buildProjectId:projectId,sourceVersion,
  stackId:"tanstack-start-v1" as const,templateId:"tanstack-start-v1" as const,
  files:[{path:"package.json",content:'{"name":"fixture"}'},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}]};
function fixture(){
 const snapshotSha256=sha(JSON.stringify({files:request.files,binaryFiles:[]}));
 const receipt={format:"zoebuild-dependency-tree-v1" as const,layerKey:"1".repeat(64),runtimeImageId:"sha256:"+"2".repeat(64),
  packageSha256:sha(request.files[0]!.content),lockSha256:sha(request.files[1]!.content),snapshotSha256,
  artifactSha256:"3".repeat(64),treeSha256:"4".repeat(64),treeBytes:10,treeEntries:1};
 const raw=JSON.stringify({kind:"node-server-bundle-v1",buildProjectId:projectId,sourceVersion,snapshotSha256,
  runtimeDependencies:receipt,artifact:{type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",
    entrypoint:"server.js",sha256:receipt.artifactSha256,totalBytes:1,files:[{path:"server.js",encoding:"utf8",data:"eA=="}]}});
 const bytes=Buffer.from(raw),objectSha256=sha(bytes);
 const expected={kind:"node-server-bundle-v1" as const,ownerId,buildProjectId:projectId,sourceVersion,snapshotSha256,
  artifactSha256:receipt.artifactSha256,objectSha256,objectKey:`published-artifacts/${ownerId}/${projectId}/${sourceVersion}/${receipt.artifactSha256}/${objectSha256}`,artifactFiles:1,artifactBytes:1};
 return {bytes,receipt,expected};
}
const original=process.env.RUNNER_SHARED_SECRET;
beforeEach(()=>{h.open.mockReset();h.open.mockResolvedValue(new Response("fixture"));process.env.RUNNER_SHARED_SECRET="s".repeat(40);});
afterEach(()=>{if(original===undefined)delete process.env.RUNNER_SHARED_SECRET;else process.env.RUNNER_SHARED_SECRET=original;});

test("minted ticket is accepted by the canonical Runner dependency export authorizer",()=>{
 const {receipt}=fixture(),now=1_800_000_000_000;
 const ticket=mintHostedDependencyExportTicket({ownerKey:actorKey,projectId,sourceVersion,receipt,secret:process.env.RUNNER_SHARED_SECRET!,now});
 const scope=authorizeDependencyExport(actorKey,{scope:{buildProjectId:projectId,sourceVersion,receipt},ticket},process.env.RUNNER_SHARED_SECRET!,now+1000);
 assert.equal(scope.buildProjectId,projectId);assert.equal(scope.sourceVersion,sourceVersion);
 assert.deepEqual(scope.receipt,receipt);
});

test("retained dependency stream binds exact bundle identity and rechecks authorization",async()=>{
 const f=fixture(),authorize=vi.fn(async()=>{});
 const source=await retainedHostedDependencySource({ownerId,projectId,sourceVersion,expected:f.expected,request,bundle:f.bytes,actorKey,authorize});
 const signal=new AbortController().signal;
 const response=await source(signal);
 assert.equal(response.status,200);assert.equal(authorize.mock.calls.length,1);assert.equal(h.open.mock.calls.length,1);
 const [calledActor,body,calledSignal]=h.open.mock.calls[0]!;
 assert.equal(calledActor,actorKey);assert.equal(calledSignal,signal);
 assert.deepEqual(body.scope,{buildProjectId:projectId,sourceVersion,receipt:f.receipt});
 authorizeDependencyExport(actorKey,body,process.env.RUNNER_SHARED_SECRET!);
});

test("tampered metadata, source hashes or missing secret cannot open an export stream",async()=>{
 const f=fixture(),authorize=async()=>{};
 for(const bad of [
  {expected:{...f.expected,snapshotSha256:"0".repeat(64)}},
  {request:{...request,files:[request.files[0],{path:"pnpm-lock.yaml",content:"changed"}]}},
  {bundle:Buffer.from(JSON.stringify({kind:"node-server-bundle-v1",buildProjectId:projectId,sourceVersion,snapshotSha256:f.expected.snapshotSha256,runtimeDependencies:{...f.receipt,extra:true},artifact:{files:[]}}))},
 ]){
  await assert.rejects(()=>retainedHostedDependencySource({ownerId,projectId,sourceVersion,expected:bad.expected??f.expected,request:bad.request??request,bundle:bad.bundle??f.bytes,actorKey,authorize}));
 }
 delete process.env.RUNNER_SHARED_SECRET;
 await assert.rejects(()=>retainedHostedDependencySource({ownerId,projectId,sourceVersion,expected:f.expected,request,bundle:f.bytes,actorKey,authorize}));
 assert.equal(h.open.mock.calls.length,0);
});
