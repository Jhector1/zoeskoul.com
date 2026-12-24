import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {EventEmitter} from "node:events";
import {PassThrough} from "node:stream";
import {test,vi} from "vitest";
const h=vi.hoisted(()=>({spawn:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("node:child_process",()=>({spawn:h.spawn}));
import {invokeHostedPrivateRuntime,parseHostedPrivateRuntimeReceipt,invokeHostedDatabasePrivateRuntime,invokeHostedRuntimeAdmission,invokeHostedRouteGrant,invokeHostedRuntimeCommit} from "./privatePublishControl";
import {VerifiedHostedBundle} from "./verifiedHostedBundle";
import {encodeFencedOperation} from "./hostedFencedProtocol";
const bytes=Buffer.from("fixture bundle"),objectSha256=createHash("sha256").update(bytes).digest("hex");
const input={ownerId:"owner-123",operationId:"operation-123",projectId:"project-123",expectedGeneration:0n,action:"publish" as const,target:{deploymentId:"deployment-123",sourceVersion:1,artifactHash:"a".repeat(64),objectSha256}};
const receipt={state:"private-runtime-ready",projectId:input.projectId,operationId:input.operationId,objectSha256,publicRouting:false,databaseAdmitted:false};
const env={NODE_ENV:"production",ZOEBUILD_PUBLISH_ENABLED:"false",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com",ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1"};
async function configured(f:()=>Promise<void>){const before=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);h.spawn.mockReset();try{await f();}finally{for(const [k,v] of Object.entries(before)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}}
test("smoke receipt requires exact identities and cannot be confused with publication or database admission",()=>{
 assert.deepEqual(parseHostedPrivateRuntimeReceipt(JSON.stringify(receipt),input),receipt);
 for(const bad of [{...receipt,publicRouting:true},{...receipt,databaseAdmitted:true},{...receipt,objectSha256:"b".repeat(64)},{...receipt,operationId:"wrong-operation"},{...receipt,projectId:"wrong-project"},{...receipt,state:"applied-active"},{...receipt,extra:true}])assert.throws(()=>parseHostedPrivateRuntimeReceipt(JSON.stringify(bad),input));
});
test("transport streams the original framed bundle and dependencies to only the pinned production command",async()=>configured(async()=>{
 const chunks:Buffer[]=[];
 h.spawn.mockImplementation((file:string,args:string[],options:unknown)=>{
  assert.equal(file,"/usr/bin/ssh");assert.equal(args.at(-1),"prepare-runtime project-123");assert.ok(args.includes("StrictHostKeyChecking=yes"));assert.deepEqual(options,{shell:false,stdio:["pipe","pipe","pipe"]});
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill:()=>{}});
  child.stdin.on("data",(chunk:Buffer)=>chunks.push(chunk));child.stdin.on("finish",()=>setImmediate(()=>{child.stdout.write(JSON.stringify(receipt));child.emit("close",0);}));return child;
 });
 for(const generation of [0n,4n]){
  chunks.length=0;
  const result=await invokeHostedPrivateRuntime("owner-123",{...input,expectedGeneration:generation},bytes,async()=>new Response("dependency-fixture",{headers:{"content-type":"application/vnd.zoebuild.dependency-tree-v1"}}));
  assert.deepEqual(result,receipt);const frame=Buffer.concat(chunks);assert.ok(frame.subarray(0,20).toString().startsWith(`ZBHOST1\n${bytes.length}\n`));assert.ok(frame.includes(bytes));assert.ok(frame.toString().includes(`"expectedGeneration":"${generation}"`));assert.ok(frame.toString().endsWith("dependency-fixture"));
 }
}));
test("wrong owner, negative generation, source digest and disabled export fail before SSH",async()=>configured(async()=>{
 const source=async()=>{throw Error("unexpected source");};
 await assert.rejects(invokeHostedPrivateRuntime("other-owner",input,bytes,source));await assert.rejects(invokeHostedPrivateRuntime("owner-123",{...input,expectedGeneration:-1n},bytes,source));await assert.rejects(invokeHostedPrivateRuntime("owner-123",input,Buffer.from("wrong"),source));process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT="0";await assert.rejects(invokeHostedPrivateRuntime("owner-123",input,bytes,source));assert.equal(h.spawn.mock.calls.length,0);
}));

test("database runtime credential is carried only by the exact authenticated SSH input frame",async()=>configured(async()=>{
 const chunks:Buffer[]=[];const password="d".repeat(64),database="zb_"+"e".repeat(40);
 h.spawn.mockImplementation((file:string,args:string[])=>{
  assert.equal(file,"/usr/bin/ssh");assert.equal(args.at(-1),"prepare-runtime project-123");assert.ok(!args.join(" ").includes(password));
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill:()=>{}});
  child.stdin.on("data",(chunk:Buffer)=>chunks.push(Buffer.from(chunk)));child.stdin.on("finish",()=>setImmediate(()=>{child.stdout.write(JSON.stringify({...receipt,databaseAdmitted:true}));child.emit("close",0);}));return child;
 });
 const dispatch={credential:{purpose:"runtime",resourceId:"resource-123",allocationId:"a".repeat(32),clusterSystemId:"12345",database,username:database+"_r",password},transport:{host:"10.0.0.2",port:5432,caPem:"-----BEGIN CERTIFICATE-----"},bytes,authorize:async()=>true} as Parameters<typeof invokeHostedDatabasePrivateRuntime>[2];
 const verified=await VerifiedHostedBundle.read({read:async()=>{throw Error("buffered read forbidden");},async *readChunks(){yield bytes;}},`published-artifacts/owner-123/project-123/1/${input.target.artifactHash}/${objectSha256}`,objectSha256);
 for(const bundle of [bytes,verified]){
  chunks.length=0;
  const result=await invokeHostedDatabasePrivateRuntime("owner-123",input,{...dispatch,bytes:bundle},async()=>new Response("dependency-fixture",{headers:{"content-type":"application/vnd.zoebuild.dependency-tree-v1"}}));
  const frame=Buffer.concat(chunks).toString();assert.ok(frame.startsWith("ZBDB1\n"));assert.equal(JSON.parse(frame.split("\n")[1]!).password,password);assert.ok(frame.includes("ZBHOST1\n"));assert.ok(frame.endsWith("dependency-fixture"));assert.deepEqual(result,{...receipt,databaseAdmitted:true});assert.ok(!JSON.stringify(result).includes(password));
 }
}));

test("host admission uses the pinned command and exact immutable operation only",async()=>configured(async()=>{
 const chunks:Buffer[]=[];
 const ack={state:"runtime-admitted",projectId:input.projectId,operationId:input.operationId,objectSha256};
 h.spawn.mockImplementation((file:string,args:string[])=>{
  assert.equal(file,"/usr/bin/ssh");assert.equal(args.at(-1),"admit-runtime project-123");assert.ok(args.includes("StrictHostKeyChecking=yes"));
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill:()=>{}});
  child.stdin.on("data",(chunk:Buffer)=>chunks.push(Buffer.from(chunk)));child.stdin.on("finish",()=>setImmediate(()=>{child.stdout.write(JSON.stringify(ack));child.emit("close",0);}));return child;
 });
 await invokeHostedRuntimeAdmission("owner-123",input,bytes,"alpha.sites.zoebuild.test","b".repeat(64),true);
 assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()),{host:"alpha.sites.zoebuild.test",operation:{operationId:input.operationId,projectId:input.projectId,action:input.action,target:input.target,expectedGeneration:"0"},snapshotSha256:"b".repeat(64),databaseRequired:true});
 await assert.rejects(invokeHostedRuntimeAdmission("other-owner",input,bytes,"alpha.sites.zoebuild.test","b".repeat(64),true));
 await assert.rejects(invokeHostedRuntimeAdmission("owner-123",input,bytes,"evil.example.com","b".repeat(64),true));
 assert.equal(h.spawn.mock.calls.length,1);
}));


test("committed route grant is sent only to the restricted renewal command",async()=>configured(async()=>{
 const now=Date.now();const grant={projectId:input.projectId,ownerId:input.ownerId,hostname:"alpha.sites.zoebuild.test",operationId:input.operationId,deploymentId:input.target.deploymentId,fence:"1",sourceVersion:1,artifactHash:input.target.artifactHash,objectSha256,snapshotSha256:"c".repeat(64),activatedAt:"2026-12-11T00:00:00.000000+00:00",databaseRequired:false,customHostnames:[],issuedAtMs:now,expiresAtMs:now+10000};
 const chunks:Buffer[]=[];
 h.spawn.mockImplementation((file:string,args:string[])=>{
  assert.equal(file,"/usr/bin/ssh");assert.equal(args.at(-1),"renew-route-grant project-123");assert.ok(args.includes("StrictHostKeyChecking=yes"));
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill:()=>{}});
  child.stdin.on("data",(chunk:Buffer)=>chunks.push(chunk));child.stdin.on("finish",()=>setImmediate(()=>{child.stdout.write(JSON.stringify({state:"route-grant-installed",operationId:grant.operationId,issuedAtMs:now}));child.emit("close",0);}));return child;
 });
 await invokeHostedRouteGrant(grant);assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()),grant);
 await assert.rejects(invokeHostedRouteGrant({...grant,expiresAtMs:now-1}));assert.equal(h.spawn.mock.calls.length,1);
}));

test("verified R2 body reaches pinned prepare and commit as exact V1 wire bytes",async()=>configured(async()=>{
 const original=Buffer.alloc(3*65536+7,23),digest=createHash("sha256").update(original).digest("hex"),intent={...input,target:{...input.target,objectSha256:digest}};
 const key=`published-artifacts/owner-123/project-123/1/${intent.target.artifactHash}/${digest}`;let reads=0;
 const verified=await VerifiedHostedBundle.read({read:async()=>{throw Error("buffered read forbidden");},async *readChunks(){reads++;yield original;}},key,digest);
 const chunks:Buffer[]=[];let command="";
 h.spawn.mockImplementation((_file:string,args:string[])=>{
  command=args.at(-1)!;const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill:()=>{}});
  child.stdin.on("data",(chunk:Buffer)=>{assert.ok(chunk.length<=65536);chunks.push(Buffer.from(chunk));});
  child.stdin.on("finish",()=>setImmediate(()=>{child.stdout.write(command.startsWith("prepare-runtime")?JSON.stringify({...receipt,objectSha256:digest}):"fixture-ack");child.emit("close",0);}));return child;
 });
 const frame=encodeFencedOperation(intent,original);
 await invokeHostedPrivateRuntime("owner-123",intent,verified,async()=>new Response("dependency-fixture",{headers:{"content-type":"application/vnd.zoebuild.dependency-tree-v1"}}));
 assert.equal(command,"prepare-runtime project-123");assert.deepEqual(Buffer.concat(chunks),Buffer.concat([Buffer.from(`ZBHOST1\n${original.length}\n`),frame,Buffer.from("dependency-fixture")]));
 chunks.length=0;assert.equal(await invokeHostedRuntimeCommit("owner-123",intent,verified),"fixture-ack");assert.equal(command,"commit-runtime project-123");assert.deepEqual(Buffer.concat(chunks),frame);assert.equal(reads,3);
}));


test("logs only the controlled remote error class and command, never stderr or credentials",async()=>configured(async()=>{
 const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
 try{
  h.spawn.mockImplementation(()=>{
   const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>{}});
   child.stdin.resume();child.stdin.on("finish",()=>setImmediate(()=>{child.stderr.write("credential=private-value\nPRODUCTION_CONTROL_FAILED=FenceError\nPRODUCTION_CONTROL_FENCE_CODE=HOSTING_RESOURCE_MEMORY_HEADROOM\n");child.emit("close",1);}));return child;
  });
  await assert.rejects(invokeHostedRuntimeAdmission("owner-123",input,bytes,"alpha.sites.zoebuild.test","b".repeat(64),false),/Private publishing control failed/);
  assert.deepEqual(warn.mock.calls,[["[ZOE-HOSTED-CONTROL-FAILURE]",{operation:"admit-runtime",projectId:input.projectId,reason:"remote-exit",exitCode:1,controllerClass:"FenceError",controllerFenceCode:"HOSTING_RESOURCE_MEMORY_HEADROOM"}]]);
  assert.ok(!JSON.stringify(warn.mock.calls).includes("private-value"));
 }finally{warn.mockRestore();}
}));

test("controller fence code survives an early exit that closes streaming stdin",async()=>configured(async()=>{
 const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
 try{
  h.spawn.mockImplementation(()=>{
   const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>{}});
   child.stdin.on("data",()=>{child.stderr.write("PRODUCTION_CONTROL_FAILED=FenceError\nPRODUCTION_CONTROL_FENCE_CODE=HOSTING_RESOURCE_BUDGET_EXHAUSTED\n");child.emit("close",1);child.stdin.destroy(Object.assign(Error("EPIPE"),{code:"EPIPE"}));});
   return child;
  });
  await assert.rejects(invokeHostedRuntimeAdmission("owner-123",input,bytes,"alpha.sites.zoebuild.test","b".repeat(64),false),
    error=>error instanceof Error&&error.message==="Private publishing control failed"&&
      (error as Error&{controllerFenceCode?:string}).controllerFenceCode==="HOSTING_RESOURCE_BUDGET_EXHAUSTED"&&
      (error as Error&{code?:string}).code==="HOSTING_RESOURCE_BUDGET_EXHAUSTED");
  assert.deepEqual(warn.mock.calls,[["[ZOE-HOSTED-CONTROL-FAILURE]",{operation:"admit-runtime",projectId:input.projectId,reason:"remote-exit",exitCode:1,controllerClass:"FenceError",controllerFenceCode:"HOSTING_RESOURCE_BUDGET_EXHAUSTED"}]]);
 }finally{warn.mockRestore();}
}));
