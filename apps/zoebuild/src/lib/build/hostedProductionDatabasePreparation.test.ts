import {REGISTERED_FULLSTACK_MANIFEST} from "@zoeskoul/build-preparation";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {beforeEach,afterEach,test,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const h=vi.hoisted(()=>({saved:vi.fn(),build:vi.fn(),feature:vi.fn(),begin:vi.fn(),admin:vi.fn(),preflight:vi.fn(),provision:vi.fn(),binding:vi.fn(),apply:vi.fn(),online:vi.fn(),journal:vi.fn(),provider:vi.fn(),runtime:vi.fn(),credential:vi.fn(),admit:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/build-preparation",async importOriginal=>({...await importOriginal<typeof import("@zoeskoul/build-preparation")>(),createRegisteredProductionBuildJob:h.build}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:h.admin,verifyStandaloneDatabaseAdmission:h.preflight,ensureProductionDatabase:h.provision,readOwnedProductionDatabaseBinding:h.binding,createStandaloneDatabaseJournal:h.journal,createStandaloneDatabaseCredentialResolver:()=>({withProductionRuntimeCredential:h.credential})}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:h.feature}));
vi.mock("./readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({getOwnedBuildProject:h.saved})}));
vi.mock("../../../../zoehosting/src/publication/hostedPublicationExecutor",()=>({beginHostedPublication:h.begin}));
vi.mock("./standaloneProductionInitialMigration",()=>({applyProductionInitialMigration:h.apply,applyProductionOnlineMigration:h.online}));
vi.mock("../../../../zoehosting/src/runtime/privatePublishControl",()=>({hostedPublishSelection:()=>null,invokeHostedFencedCommand:h.provider,invokeHostedPrivateRuntime:h.runtime,invokeHostedRuntimeAdmission:h.admit}));
vi.mock("../../../../zoehosting/src/publication/hostedFencedPublication",()=>({executeOwnedFencedPublication:h.provider,recoverOwnedFencedPublication:h.provider}));
import * as migrationJournal from "./standaloneVerificationMigrationJournal";
import {admitPreparedHostedProductionRuntime as admit,prepareOwnedHostedProductionDatabase as prepare,dispatchPreparedHostedPrivateRuntime as dispatch,dispatchPreparedHostedDatabaseRuntime as dispatchDatabase,type HostedDatabaseRuntimeDispatch} from "./hostedProductionDatabasePreparation";
import {publishFencedRelease,fencedBundleKey} from "./hostedFencedRelease";
const env={NODE_ENV:"production",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"456",UPSTASH_REDIS_REST_URL:"https://example.invalid",UPSTASH_REDIS_REST_TOKEN:"fixture",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_PUBLISH_ENABLED:"0",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.com",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.net",ZOEBUILD_APP_DB_ADMIN_HOST:"10.10.0.8",ZOEBUILD_APP_DB_ADMIN_PORT:"55434",ZOEBUILD_APP_DB_ADMIN_CA_B64:Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64")};
const target={deploymentId:"deployment-one",sourceVersion:1,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64)};
const intent={ownerId:"owner-one",projectId:"project-one",operationId:"operation-one",expectedGeneration:0n,action:"publish" as const,target};
const sql='CREATE TABLE "Product" ("id" TEXT NOT NULL, CONSTRAINT "Product_pkey" PRIMARY KEY ("id"));';
const files=[{path:"prisma.config.ts",content:"fixture"},{path:"prisma/schema.prisma",content:"fixture"},{path:"prisma/migrations/init/migration.sql",content:sql}];
const hash=(files:readonly {path:string;content:string}[])=>createHash("sha256").update(JSON.stringify({files,binaryFiles:[]})).digest("hex");
const ref={kind:"node-server-bundle-v1" as const,ownerId:intent.ownerId,buildProjectId:intent.projectId,sourceVersion:1,snapshotSha256:hash(files),artifactSha256:target.artifactHash,objectSha256:target.objectSha256,objectKey:"fixture",artifactBytes:10,artifactFiles:1};
const events:string[]=[];
let claimed=false,pending=true,identity=true,owned=true,completeCount=1;
let completed:unknown;
const client={
 $queryRaw:async()=>[{ok:identity}],
 buildProject:{findFirst:async()=>owned?{id:intent.projectId,hostedActivation:null}:null},
 buildHostedPublicationOperation:{findFirst:async({where}:{where:Record<string,unknown>})=>pending&&typeof where.supersededBy!=="string"?{id:intent.operationId}:null},
 buildRun:{create:async({data}:{data:{meta:unknown}})=>{assert.ok(data.meta);if(claimed)throw Error("duplicate claim");claimed=true;events.push("claim");return {id:"hosted-db:operation-one"};},findFirst:async()=>claimed?{id:"hosted-db:operation-one"}:null,updateMany:async({data}:{data:unknown})=>{events.push("complete");completed=data;return {count:completeCount};}},
} as unknown as PrismaClient;
const admin={fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async()=>{throw Error("unexpected direct DB call");}};
beforeEach(()=>{
 for(const m of Object.values(h))m.mockReset();
 events.length=0;claimed=false;pending=true;identity=true;owned=true;completeCount=1;completed=undefined;
 h.saved.mockResolvedValue({buildProjectId:intent.projectId,sourceVersion:1,status:"draft",stackId:"tanstack-start-v1",workspace:{},specification:{requirements:{database:true}}});
 h.build.mockReturnValue({files});h.feature.mockResolvedValue(null);h.admin.mockReturnValue(admin);h.preflight.mockResolvedValue(undefined);
 h.begin.mockImplementation(async()=>{events.push("publication");return {state:"pending",operation:intent};});
 h.provision.mockImplementation(async ({scope,authorize}:{scope:unknown;authorize:(s:unknown)=>Promise<boolean>})=>{assert.equal(await authorize(scope),true);events.push("allocate");return {resourceId:"resource-one",state:"ready"};});
 h.binding.mockResolvedValue({resourceId:"resource-one",allocationId:"1".repeat(32),database:"fixture-db",clusterSystemId:"123"});
 h.apply.mockImplementation(async({authorize}:{authorize:()=>Promise<boolean>})=>{assert.equal(await authorize(),true);events.push("migrate");});
 vi.spyOn(migrationJournal,"reconcileProductionMigrationHistory").mockImplementation(async ({authorize})=>{assert.equal(await authorize(),true);events.push("acl");});
});
afterEach(()=>vi.restoreAllMocks());
test("binds initial allocation and migration to a pending publication and leaves runtime unadmitted",async()=>{
 assert.equal((await prepare(client,intent,ref,env)).state,"pending");
 assert.deepEqual(events,["publication","claim","allocate","migrate","acl","complete"]);
 assert.deepEqual((completed as {meta:{history:unknown}}).meta.history,[{name:"init",checksum:createHash("sha256").update(sql).digest("hex")}]);
 assert.equal((completed as {meta:{runtime:string}}).meta.runtime,"not-admitted");
 assert.equal(h.apply.mock.calls[0]?.[0].scope.environment,"production");
 assert.equal(h.apply.mock.calls[0]?.[0].baseline.length,0);
});
test("a duplicate migration claim cannot repeat allocation or DDL",async()=>{
 await prepare(client,intent,ref,env);await assert.rejects(prepare(client,intent,ref,env),/duplicate claim/);
 assert.equal(h.provision.mock.calls.length,1);assert.equal(h.apply.mock.calls.length,1);
});
test("wrong owner, generation, saved digest, platform and entitlement are rejected before mutation",async()=>{
 await assert.rejects(prepare(client,{...intent,ownerId:"other-owner"},ref,env));
 await assert.rejects(prepare(client,{...intent,expectedGeneration:1n},ref,env));
 await assert.rejects(prepare(client,intent,{...ref,snapshotSha256:"f".repeat(64)},env));
 identity=false;await assert.rejects(prepare(client,intent,ref,env));identity=true;
 h.feature.mockResolvedValue({code:"fixture-denied",status:403});await assert.rejects(prepare(client,intent,ref,env));
 assert.deepEqual(events,[]);
});
test("requires the exact durable publication before claiming",async()=>{pending=false;await assert.rejects(prepare(client,intent,ref,env));assert.deepEqual(events,["publication"]);});
test("a migration error leaves a consumed claim and no readiness receipt",async()=>{h.apply.mockRejectedValue(Error("migration failure"));await assert.rejects(prepare(client,intent,ref,env),/migration failure/);assert.deepEqual(events,["publication","claim","allocate"]);assert.equal(completed,undefined);});
test("a revoked publication cannot record database readiness",async()=>{h.apply.mockImplementation(async()=>{events.push("migrate");pending=false;});await assert.rejects(prepare(client,intent,ref,env));assert.equal(completed,undefined);});
test("a database-free saved project needs no allocation, and incomplete full-stack source is denied",async()=>{
 const staticFiles=[{path:"src/routes/index.tsx",content:"fixture"}];
 h.saved.mockResolvedValue({buildProjectId:intent.projectId,sourceVersion:1,status:"draft",stackId:"tanstack-start-v1",workspace:{},specification:{requirements:{database:false}}});
 h.build.mockReturnValue({files:[{path:"package.json",content:REGISTERED_FULLSTACK_MANIFEST}]});
 await assert.rejects(prepare(client,intent,{...ref,snapshotSha256:hash([{path:"package.json",content:REGISTERED_FULLSTACK_MANIFEST}])},env));assert.deepEqual(events,[]);
 h.build.mockReturnValue({files:staticFiles});await prepare(client,intent,{...ref,snapshotSha256:hash(staticFiles)},env);
 assert.deepEqual(events,["publication","claim","complete"]);assert.equal(h.admin.mock.calls.length,0);
});

test("canonical fenced release prepares the same durable publication without dispatching the hosted provider",async()=>{
 const original=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
 Object.assign(process.env,env);
 try{
  const bytes=Buffer.from("verified fixture bundle"),objectSha256=createHash("sha256").update(bytes).digest("hex");
  const scopedRef={...ref,objectSha256,objectKey:fencedBundleKey(intent.ownerId,intent.projectId,{...target,objectSha256})};
  const tx={buildProject:{findFirst:async()=>({hostedActivation:null})},buildHostedPublicationOperation:{findFirst:async()=>null},buildArtifact:{findUnique:async({where}:{where:Record<string,unknown>})=>{assert.deepEqual(where,{buildProjectId_sourceVersion_artifactHash_outputPath:{buildProjectId:intent.projectId,sourceVersion:scopedRef.sourceVersion,artifactHash:scopedRef.artifactSha256,outputPath:scopedRef.objectKey}});return null;},create:async({data}:{data:Record<string,unknown>})=>({...data,id:"artifact-one"})},buildDeployment:{findUnique:async()=>null,create:async({data}:{data:Record<string,unknown>})=>data}};
  const releaseClient={...client,$transaction:async (fn:(value:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
  h.begin.mockImplementation(async(_client:unknown,operation:unknown)=>{events.push("publication");return {state:"pending",operation};});
  const result=await publishFencedRelease(releaseClient,{ownerId:intent.ownerId,projectId:intent.projectId,hostname:"alpha.sites.zoebuild.test"},0n,scopedRef,bytes);
  assert.equal(result.state,"pending");assert.deepEqual(events,["publication","claim","allocate","migrate","acl","complete"]);
  assert.equal(h.provider.mock.calls.length,0);
  assert.equal(result.operation.target?.objectSha256,objectSha256);
 }finally{for(const [key,value] of Object.entries(original)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});

test("host admission requires the exact durable database preparation and reservation",async()=>{
 const original=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
 try{
  const bytes=Buffer.from("admission fixture"),objectSha256=createHash("sha256").update(bytes).digest("hex");
  const input={...intent,target:{...target,objectSha256}},reference={...ref,objectSha256};
  const meta={kind:"zoebuild-hosted-production-database-v1",ownerId:intent.ownerId,operationId:intent.operationId,deploymentId:target.deploymentId,snapshotSha256:ref.snapshotSha256,artifactHash:target.artifactHash,objectSha256,databaseRequired:false,runtime:"not-admitted"};
  const db={...client,buildRun:{findFirst:async()=>({meta})}} as unknown as PrismaClient;
  await admit(db,input,reference,bytes,"alpha.sites.zoebuild.test",false);
  assert.equal(h.admit.mock.calls.length,1);
  await assert.rejects(admit(db,input,reference,bytes,"alpha.sites.zoebuild.test",true));
  pending=false;await assert.rejects(admit(db,input,reference,bytes,"alpha.sites.zoebuild.test",false));
  assert.equal(h.admit.mock.calls.length,1);
 }finally{for(const [key,value] of Object.entries(original)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});

async function privateFixture(run:(x:{scoped:typeof intent;reference:typeof ref;bytes:Buffer;source:(signal:AbortSignal)=>Promise<Response>;db:PrismaClient;events:string[];setPrepared:(v:boolean)=>void;setRevoked:()=>void})=>Promise<void>){
 const keys={...env,ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1"};
 const original=Object.fromEntries(Object.keys(keys).map(k=>[k,process.env[k]]));Object.assign(process.env,keys);
 try{
  const bytes=Buffer.from("private candidate fixture"),objectSha256=createHash("sha256").update(bytes).digest("hex");
  const scoped={...intent,target:{...target,objectSha256}};
  const reference={...ref,objectSha256,objectKey:fencedBundleKey(intent.ownerId,intent.projectId,scoped.target)};
  const source=async(_signal:AbortSignal)=>new Response("fixture");
  let prepared=true,revoked=false;let claim:Record<string,unknown>|null=null;const trace:string[]=[];
  const db={...client,buildHostedPublicationOperation:{findFirst:async()=>revoked?null:{id:scoped.operationId}},buildRun:{
   findFirst:async({where}:{where:Record<string,unknown>})=>{
    if(where.id===`hosted-db:${scoped.operationId}`){
     assert.equal(where.status,"succeeded");assert.deepEqual((where.meta as {equals:unknown}).equals,{kind:"zoebuild-hosted-production-database-v1",ownerId:scoped.ownerId,operationId:scoped.operationId,deploymentId:scoped.target.deploymentId,snapshotSha256:reference.snapshotSha256,artifactHash:scoped.target.artifactHash,objectSha256,databaseRequired:false,history:[],binding:null,runtime:"not-admitted"});return prepared?{id:where.id}:null;
    }
    return claim&&where.id===claim.id&&where.status===claim.status?{id:claim.id}:null;
   },findUnique:async({where}:{where:Record<string,unknown>})=>claim&&where.id===claim.id?{...claim}:null,
   create:async({data}:{data:Record<string,unknown>})=>{if(claim)throw Error("duplicate runtime claim");claim=data;trace.push("claim");return {id:data.id};},
   updateMany:async({where,data}:{where:Record<string,unknown>;data:Record<string,unknown>})=>{
    assert.ok(claim);assert.equal(where.id,claim.id);assert.deepEqual((where.meta as {equals:unknown}).equals,claim.meta);
    if(data.status==="running"){
     assert.equal(where.status,"failed");assert.equal(where.errorCode,"HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED");assert.equal(where.completedAt,claim.completedAt);
     claim={...claim,...data,errorCode:null,completedAt:null};trace.push("reopen-claim");return {count:1};
    }
    assert.equal(where.status,"running");assert.equal(where.errorCode,null);assert.equal(where.completedAt,null);
    if(data.status==="failed"){assert.equal(data.errorCode,"HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED");assert.ok(data.completedAt instanceof Date);assert.equal(data.meta,undefined);trace.push("failed");}
    else{assert.equal(data.status,"succeeded");trace.push("ready");}
    claim={...claim,...data};return {count:1};
   }
  }} as unknown as PrismaClient;
  h.runtime.mockImplementation(async(_owner:unknown,_intent:unknown,_bytes:unknown,source:(signal:AbortSignal)=>Promise<Response>)=>{trace.push("dispatch");await source(new AbortController().signal);return {state:"private-runtime-ready",projectId:scoped.projectId,operationId:scoped.operationId,objectSha256,publicRouting:false,databaseAdmitted:false};});
  await run({scoped,reference,bytes,source,db,events:trace,setPrepared:v=>{prepared=v;},setRevoked:()=>{revoked=true;}});
 }finally{for(const [k,v] of Object.entries(original)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
test("private runtime dispatch claims the same prepared operation, records smoke only, and never redispatches",async()=>privateFixture(async({scoped,reference,bytes,source,db,events})=>{
 const receipt=await dispatch(db,scoped,reference,bytes,source);
 assert.equal(receipt.publicRouting,false);assert.equal(receipt.databaseAdmitted,false);assert.deepEqual(events,["claim","dispatch","ready"]);
 await assert.rejects(dispatch(db,scoped,reference,bytes,source),/duplicate runtime claim/);assert.equal(h.runtime.mock.calls.length,1);
}));
test("private runtime rejects absent database-free preparation, revoked operation and wrong artifact before dispatch",async()=>privateFixture(async({scoped,reference,bytes,source,db,events,setPrepared,setRevoked})=>{
 await assert.rejects(dispatch(db,scoped,reference,Buffer.from("wrong"),source));setPrepared(false);await assert.rejects(dispatch(db,scoped,reference,bytes,source));setPrepared(true);setRevoked();await assert.rejects(dispatch(db,scoped,reference,bytes,source));assert.deepEqual(events,[]);assert.equal(h.runtime.mock.calls.length,0);
}));
test("ambiguous transport failure retains the consumed runtime claim",async()=>privateFixture(async({scoped,reference,bytes,source,db,events})=>{
 h.runtime.mockRejectedValue(Error("SSH outcome unknown"));await assert.rejects(dispatch(db,scoped,reference,bytes,source),/HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED/);assert.deepEqual(events,["claim","failed"]);await assert.rejects(dispatch(db,scoped,reference,bytes,source),/duplicate runtime claim/);assert.equal(h.runtime.mock.calls.length,1);
}));
test("explicit recovery reopens only the exact terminal failed static claim",async()=>privateFixture(async({scoped,reference,bytes,source,db,events})=>{
 h.runtime.mockRejectedValueOnce(Error("SSH outcome unknown"));await assert.rejects(dispatch(db,scoped,reference,bytes,source),/HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED/);assert.deepEqual(events,["claim","failed"]);
 // Ordinary dispatch never reopens it.
 await assert.rejects(dispatch(db,scoped,reference,bytes,source),/duplicate runtime claim/);assert.equal(h.runtime.mock.calls.length,1);
 h.runtime.mockImplementation(async(_owner:unknown,_intent:unknown,_bytes:unknown,source:(signal:AbortSignal)=>Promise<Response>)=>{events.push("dispatch");await source(new AbortController().signal);return {state:"private-runtime-ready",projectId:scoped.projectId,operationId:scoped.operationId,objectSha256:reference.objectSha256,publicRouting:false,databaseAdmitted:false};});
 const receipt=await dispatch(db,scoped,reference,bytes,source,true);
 assert.equal(receipt.publicRouting,false);assert.deepEqual(events,["claim","failed","reopen-claim","dispatch","ready"]);assert.equal(h.runtime.mock.calls.length,2);
 // A changed artifact/identity or non-failed claim is never reopened.
 const foreign={...db,buildRun:{...db.buildRun,findUnique:async()=>({id:`hosted-runtime:${scoped.operationId}`,buildProjectId:scoped.projectId,operation:"deploy",provider:"zoebuild-hosted-private-runtime-v1",sourceVersion:scoped.target.sourceVersion,status:"failed",errorCode:"HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED",completedAt:new Date(),meta:{kind:"zoebuild-hosted-private-runtime-v1",ownerId:"other-owner"}})}} as unknown as PrismaClient;
 await assert.rejects(dispatch(foreign,scoped,reference,bytes,source,true),/duplicate runtime claim/);
}));


test("static runtime failure revokes the dependency callback even if failure settlement is unavailable",async()=>privateFixture(async({scoped,reference,bytes,source,db,events})=>{
 let callback:((signal:AbortSignal)=>Promise<Response>)|undefined;
 h.runtime.mockImplementationOnce(async(_owner:unknown,_intent:unknown,_bytes:unknown,exportSource:(signal:AbortSignal)=>Promise<Response>)=>{callback=exportSource;throw Error("unknown transport");});
 const settle=vi.spyOn(db.buildRun,"updateMany").mockRejectedValueOnce(Error("database unavailable"));
 await assert.rejects(dispatch(db,scoped,reference,bytes,source),/HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED/);
 assert.equal(settle.mock.calls.length,1);assert.deepEqual(events,["claim"]);assert.ok(callback);
 await assert.rejects(callback(new AbortController().signal));
 await assert.rejects(dispatch(db,scoped,reference,bytes,source),/duplicate runtime claim/);assert.equal(h.runtime.mock.calls.length,1);
}));

async function databaseRuntimeFixture(run:(x:{dispatch:()=>Promise<unknown>;db:PrismaClient;invoke:HostedDatabaseRuntimeDispatch;scoped:typeof intent;reference:typeof ref;bytes:Buffer;setPrepared:(v:boolean)=>void;setRevoked:()=>void;trace:string[];authority:()=>Promise<boolean>;readiness:()=>unknown})=>Promise<void>,generation=0n){
 const runtimeEnv={...env,ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1"};
 const bytes=Buffer.from("verified database runtime artifact"),objectSha256=createHash("sha256").update(bytes).digest("hex");
 const scoped={...intent,expectedGeneration:generation,target:{...target,objectSha256}},reference={...ref,objectSha256,objectKey:fencedBundleKey(intent.ownerId,intent.projectId,scoped.target)};
 const binding={resourceId:"resource-one",allocationId:"1".repeat(32),database:"zb_"+"a".repeat(40),clusterSystemId:"123"};
 const preparedMeta={kind:"zoebuild-hosted-production-database-v1",ownerId:scoped.ownerId,operationId:scoped.operationId,deploymentId:scoped.target.deploymentId,snapshotSha256:reference.snapshotSha256,artifactHash:scoped.target.artifactHash,objectSha256,databaseRequired:true,history:[{name:"init",checksum:createHash("sha256").update(sql).digest("hex")}],binding,runtime:"not-admitted"};
 let prepared=true,revoked=false,claim:Record<string,unknown>|null=null,ready:unknown,auth:()=>Promise<boolean>=async()=>false;
 const trace:string[]=[];
 const db={...client,buildProject:{findFirst:async()=>({id:scoped.projectId,hostedActivation:generation===0n?null:{generation,deploymentId:"previous-deployment"}})},buildHostedPublicationOperation:{findFirst:async()=>revoked?null:{id:scoped.operationId}},buildRun:{
  findFirst:async({where}:{where:Record<string,unknown>})=>{
   if(where.id===`hosted-db:${scoped.operationId}`){if(where.meta)assert.deepEqual((where.meta as {equals:unknown}).equals,preparedMeta);return prepared?{meta:preparedMeta,id:where.id}:null;}
   if(!claim||where.id!==claim.id||where.status!==claim.status)return null;
   assert.deepEqual((where.meta as {equals:unknown}).equals,claim.meta);return {id:claim.id};
  },findUnique:async({where}:{where:Record<string,unknown>})=>claim&&where.id===claim.id?{...claim}:null,
  create:async({data}:{data:Record<string,unknown>})=>{if(claim)throw Error("duplicate database runtime claim");claim=data;trace.push("claim");return {id:data.id};},
  updateMany:async({where,data}:{where?:Record<string,unknown>;data:Record<string,unknown>})=>{assert.ok(claim);if(data.status==="running"){
   assert.equal(where?.status,"failed");assert.equal(where?.errorCode,"HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");assert.equal(where?.completedAt,claim.completedAt);assert.deepEqual((where?.meta as {equals:unknown}).equals,claim.meta);
   claim={...claim,...data,errorCode:null,completedAt:null};trace.push("reopen-claim");return {count:1};}
   if(data.status==="failed"){claim={...claim,...data};trace.push("failed");return {count:1};}assert.equal(data.status,"succeeded");claim={...claim,...data};ready=data.meta;trace.push("ready");return {count:1};}
 }} as unknown as PrismaClient;
 h.binding.mockResolvedValue(binding);
 h.credential.mockImplementation(async(input:{scope:unknown;authorize:(s:unknown,p:string)=>Promise<boolean>},consume:(c:unknown)=>Promise<void>)=>{
  assert.equal(await input.authorize(input.scope,"migration"),false);assert.equal(await input.authorize(input.scope,"runtime"),true);
  trace.push("vault");await consume({...binding,username:binding.database+"_r",password:"c".repeat(64),purpose:"runtime"});
 });
 vi.spyOn(migrationJournal,"reopenProductionMigrationRuntime").mockImplementation(async ({authorize,history})=>{assert.equal(await authorize(),true);assert.deepEqual(history,preparedMeta.history);trace.push("reopen");});
 vi.spyOn(migrationJournal,"verifyOpenProductionMigrationRuntime").mockImplementation(async ({authorize,history})=>{assert.equal(await authorize(),true);assert.deepEqual(history,preparedMeta.history);trace.push("verify-open");});
 const invoke:HostedDatabaseRuntimeDispatch=async input=>{auth=input.authorize;assert.equal(await auth(),true);assert.equal(input.credential.username,binding.database+"_r");assert.equal(input.credential.purpose,"runtime");assert.ok(input.bytes instanceof Uint8Array);assert.deepEqual(Buffer.from(input.bytes),bytes);assert.equal(input.transport.host,"10.10.0.8");trace.push("dispatch");return {state:"private-runtime-ready",projectId:scoped.projectId,operationId:scoped.operationId,objectSha256,publicRouting:false,databaseAdmitted:true};};
 await run({dispatch:()=>dispatchDatabase(db,scoped,reference,bytes,invoke,runtimeEnv),db,invoke,scoped,reference,bytes,setPrepared:v=>{prepared=v;},setRevoked:()=>{revoked=true;},trace,authority:()=>auth(),readiness:()=>ready});
}
test("database runtime handoff claims the exact prepared publication, reopens before dispatch and persists only a receipt",async()=>databaseRuntimeFixture(async f=>{
 const r=await f.dispatch();assert.deepEqual(f.trace,["claim","vault","reopen","dispatch","ready"]);assert.equal((r as {databaseAdmitted:boolean}).databaseAdmitted,true);assert.equal(JSON.stringify(f.readiness()).includes("c".repeat(64)),false);assert.equal(await f.authority(),true);f.setRevoked();assert.equal(await f.authority(),false);
}));
test("database runtime handoff denies stale scope, missing preparation and mismatched artifact before the claim",async()=>databaseRuntimeFixture(async f=>{
 await assert.rejects(dispatchDatabase(f.db,f.scoped,f.reference,Buffer.from("wrong"),f.invoke,{...env,ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1"}));f.setPrepared(false);await assert.rejects(f.dispatch());f.setPrepared(true);f.setRevoked();await assert.rejects(f.dispatch());assert.deepEqual(f.trace,[]);
}));
test("database runtime handoff never opens or releases credentials twice after ambiguous dispatch",async()=>databaseRuntimeFixture(async f=>{
 const runtimeEnv={...env,ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1"};
 await assert.rejects(dispatchDatabase(f.db,f.scoped,f.reference,f.bytes,async()=>{throw Error("unknown outcome");},runtimeEnv),/HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED/);
 await assert.rejects(f.dispatch(),/duplicate database runtime claim/);assert.deepEqual(f.trace,["claim","vault","reopen","failed"]);assert.equal(f.readiness(),undefined);
}));
test("explicit recovery reopens only the exact terminal failed database claim",async()=>databaseRuntimeFixture(async f=>{
 const runtimeEnv={...env,ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1"};
 await assert.rejects(dispatchDatabase(f.db,f.scoped,f.reference,f.bytes,async input=>{await f.invoke(input);throw Error("unknown outcome");},runtimeEnv),/HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED/);
 assert.deepEqual(f.trace,["claim","vault","reopen","dispatch","failed"]);
 await assert.rejects(f.dispatch(),/duplicate database runtime claim/);assert.equal(f.trace.length,5);
 const receipt=await dispatchDatabase(f.db,f.scoped,f.reference,f.bytes,f.invoke,runtimeEnv,true);
 assert.equal((receipt as {databaseAdmitted:boolean}).databaseAdmitted,true);
 assert.deepEqual(f.trace,["claim","vault","reopen","dispatch","failed","reopen-claim","vault","reopen","dispatch","ready"]);
 assert.equal(await f.authority(),true);
 // Direct ordinary dispatch remains closed after the recovery attempt.
 await assert.rejects(f.dispatch(),/duplicate database runtime claim/);
}));
test("database runtime handoff rejects extra receipt fields and revoked authorization before recording readiness",async()=>databaseRuntimeFixture(async f=>{
 const runtimeEnv={...env,ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1"};
 await assert.rejects(dispatchDatabase(f.db,f.scoped,f.reference,f.bytes,async input=>{const receipt=await f.invoke(input);f.setRevoked();return {...receipt,secret:input.credential.password};},runtimeEnv));
 assert.deepEqual(f.trace,["claim","vault","reopen","dispatch","failed"]);assert.equal(await f.authority(),false);assert.equal(f.readiness(),undefined);
}));

test("unchanged-schema republication verifies the already-open database without reopening it",async()=>databaseRuntimeFixture(async f=>{
 await f.dispatch();assert.deepEqual(f.trace,["claim","vault","verify-open","dispatch","ready"]);
},1n));

async function onlinePreparationFixture(sqlText:string,run:(input:{db:PrismaClient;scoped:typeof intent;reference:typeof ref;binding:{resourceId:string;allocationId:string;database:string;clusterSystemId:string}})=>Promise<void>,changed=true){
 const baseline=[{name:"init",checksum:createHash("sha256").update(sql).digest("hex")}];
 const binding={resourceId:"resource-one",allocationId:"1".repeat(32),database:"fixture-db",clusterSystemId:"123"};
 const prior={kind:"zoebuild-hosted-production-database-v1",ownerId:intent.ownerId,databaseRequired:true,history:baseline,binding,runtime:"not-admitted"};
 const scoped={...intent,expectedGeneration:1n};
 const nextFiles=changed?[...files,{path:"prisma/migrations/next/migration.sql",content:sqlText}]:files;
 const reference={...ref,snapshotSha256:hash(nextFiles)};
 const db={...client,buildProject:{findFirst:async()=>({id:intent.projectId,hostedActivation:{generation:1n,deploymentId:"prior-deployment"}})},buildRun:{...client.buildRun,findFirst:async({where}:{where:{id:unknown}})=>typeof where.id==="object"?{meta:prior}:claimed?{id:where.id}:null}} as unknown as PrismaClient;
 h.build.mockReturnValue({files:nextFiles});h.binding.mockResolvedValue(binding);
 h.online.mockImplementation(async({authorize,baseline:old,target:next}:{authorize:()=>Promise<boolean>;baseline:unknown;target:unknown[]})=>{assert.equal(await authorize(),true);assert.deepEqual(old,baseline);assert.equal(next.length,2);events.push("online-migrate");});
 vi.spyOn(migrationJournal,"verifyOpenProductionMigrationRuntime").mockImplementation(async ({authorize,history})=>{assert.equal(await authorize(),true);assert.equal(history.length,changed?2:1);events.push("verify-open");});
 await run({db,scoped,reference,binding});
}
test("appends only new-table migrations on the exact retained database before private runtime admission",async()=>onlinePreparationFixture('CREATE TABLE "Supplier" ("id" TEXT NOT NULL);',async f=>{
 await prepare(f.db,f.scoped,f.reference,env);assert.deepEqual(events,["publication","claim","online-migrate","verify-open","complete"]);assert.equal(h.provision.mock.calls.length,0);assert.equal(h.apply.mock.calls.length,0);assert.deepEqual((completed as {meta:{binding:unknown}}).meta.binding,f.binding);
}));
test("unchanged history verifies the same retained binding without DDL",async()=>onlinePreparationFixture('',async f=>{
 await prepare(f.db,f.scoped,f.reference,env);assert.deepEqual(events,["publication","claim","verify-open","complete"]);assert.equal(h.online.mock.calls.length,0);
},false));
test("incompatible history is denied before claiming a publication",async()=>onlinePreparationFixture('ALTER TABLE "Product" ADD COLUMN "name" TEXT;',async f=>{
 await assert.rejects(prepare(f.db,f.scoped,f.reference,env),/APP_DATABASE_ADDITIVE_MIGRATION_UNSUPPORTED/);assert.deepEqual(events,[]);assert.equal(h.online.mock.calls.length,0);
}));
test("different database allocation never produces a preparation receipt",async()=>onlinePreparationFixture('CREATE TABLE "Supplier" ("id" TEXT NOT NULL);',async f=>{
 h.binding.mockResolvedValue({...f.binding,allocationId:"2".repeat(32)});await assert.rejects(prepare(f.db,f.scoped,f.reference,env));assert.equal(h.online.mock.calls.length,0);assert.ok(!events.includes("complete"));
}));

test("uncertain online DDL does not retry or mark database preparation ready",async()=>onlinePreparationFixture('CREATE TABLE "Supplier" ("id" TEXT NOT NULL);',async f=>{
 h.online.mockRejectedValue(Error("migration outcome unknown"));await assert.rejects(prepare(f.db,f.scoped,f.reference,env),/migration outcome unknown/);await assert.rejects(prepare(f.db,f.scoped,f.reference,env),/duplicate claim/);assert.equal(h.online.mock.calls.length,1);assert.ok(!events.includes("complete"));assert.ok(!events.includes("verify-open"));
}));


test("private publication forwards its own durable ticket and exact attempt to the canonical binding reader",async()=>{
 const {withHostingAdmission,privateWorkerAdmissionTicket}=await import("../../../../zoehosting/src/authority/admission");
 await withHostingAdmission(client,"private-worker",async()=>{
  const ticket=privateWorkerAdmissionTicket();assert.ok(ticket);
  await prepare(client,intent,ref,env);
  expectBinding(ticket);
 });
 function expectBinding(ticket:string){assert.deepEqual(h.binding.mock.calls[0]?.[4],{ticket,operationId:intent.operationId,snapshotSha256:ref.snapshotSha256,expectedGeneration:"0"});}
});
