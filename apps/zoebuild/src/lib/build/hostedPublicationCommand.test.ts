import {REGISTERED_FULLSTACK_MANIFEST} from "@zoeskoul/build-preparation";
import assert from "node:assert/strict";
import {isDeepStrictEqual} from "node:util";
import {beforeEach,afterEach,test,vi} from "vitest";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
const h=vi.hoisted(()=>({saved:vi.fn(),build:vi.fn(),feature:vi.fn(),compile:vi.fn(),databaseCompile:vi.fn(),databaseRecovery:vi.fn(),stage:vi.fn(),read:vi.fn(),hostname:vi.fn(),publish:vi.fn(),recover:vi.fn(),stream:vi.fn(),media:vi.fn(),predecessor:vi.fn(),quiescent:vi.fn(),restoreHealth:vi.fn(),acquire:vi.fn(),check:vi.fn(),close:vi.fn(),sourceWriter:vi.fn(),saveSource:vi.fn(),retainedDependency:vi.fn(),localStore:vi.fn(),remoteStore:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/build-preparation",async importOriginal=>({...await importOriginal<typeof import("@zoeskoul/build-preparation")>(),
 createRegisteredProductionBuildJob:h.build,
 inspectProjectCompatibility:(w:unknown)=>({restore:h.build({workspace:w}).files.some((f:{path:string})=>f.path==="src/routes/api.health.ts")?[]:["src/routes/api.health.ts"]}),
 prepareCompatibleProject:(w:unknown)=>({workspace:h.restoreHealth(w)??w})}));
vi.mock("@zoeskoul/db/zoe-generation-ownership",()=>({acquireZoeGenerationOwnership:h.acquire}));
vi.mock("./saveBuildProjectSource",()=>({createPrismaBuildProjectSourceWriter:h.sourceWriter}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({openRunnerRuntimeDependencyStream:h.stream}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:h.feature}));
vi.mock("./readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({getOwnedBuildProject:h.saved})}));
vi.mock("./zoeMediaPreviewReference",()=>({hasUnpublishedZoeMediaReferences:h.media}));
vi.mock("./buildExecutorValidation",()=>({executeTrustedProductionBuildAtRunner:h.compile}));
vi.mock("../../../../zoehosting/src/runtime/hostedPublicationDatabaseBuild",()=>({executeHostedPublicationDatabaseBuild:h.databaseCompile}));
vi.mock("./standaloneSyntheticBrowserDebug",()=>({confirmRunnerQuiescent:h.quiescent}));
vi.mock("../../../../zoehosting/src/recovery/hostedPublicationDatabaseRecovery",()=>({reconcileExpiredHostedPublicationDatabase:h.databaseRecovery}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2PublishBundleStore:h.localStore}));
vi.mock("@zoeskoul/storage-client/client",()=>({remotePublicationStore:h.remoteStore}));
vi.mock("./tanstackPublishArtifact",()=>({stageTanstackPublishArtifact:h.stage}));
vi.mock("../../../../zoehosting/src/domains/hostedHostname",()=>({reserveHostedHostname:h.hostname}));
vi.mock("../../../../zoehosting/src/publication/hostedFencedRelease",()=>({publishFencedRelease:h.publish,recoverFailedFencedRelease:h.recover}));
vi.mock("../../../../zoehosting/src/publication/hostedRetainedDependencyStream",()=>({retainedHostedDependencySource:h.retainedDependency}));
vi.mock("../../../../zoehosting/src/publication/hostedManagementCommand",()=>({advanceHostedManagement:async()=>false,hostedManagementBusy:async()=>false}));
vi.mock("../../../../zoehosting/src/publication/hostedPublicationSupersession",()=>({readSupersessionPredecessor:h.predecessor}));
import {enqueueHostedPublication,advanceHostedPublication,readHostedPublicationCommand,startHostedPublicationSupervisor,readActiveHostedPublicationBuild} from "./hostedPublicationCommand";
const s={ownerId:"owner-fixture",projectId:"project-fixture"};
const env={ZOEBUILD_PUBLICATION_STORAGE_MODE:"local",NODE_ENV:"production",ZOEBUILD_GENERATION_WORKER_PROCESS:"1",ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1",ZOEBUILD_PUBLISH_ENABLED:"false",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com"};
const original={...process.env};
const request={files:[{path:"src/index.ts",content:"fixture"}]};
const sha=(v:string|Uint8Array)=>createHash("sha256").update(v).digest("hex");
const snapshotSha256=sha(JSON.stringify({files:request.files,binaryFiles:[]}));
const bytes=Buffer.from("artifact");
const ref={objectKey:"fixture",snapshotSha256,objectSha256:sha(bytes)};
const receipt={fixture:true},ticket={expiresAtMs:Date.now()+60_000,signature:"fixture"};
const execution={ok:true,result:{artifact:{type:"node-server-bundle"},runtimeDependencies:receipt,dependencyExportTicket:ticket}};
let archived:Record<string,any>[];
let row:Record<string,any>|null,committed:Record<string,unknown>|null,prior:Record<string,unknown>|null,owned:boolean,version:number,generation:bigint,mutationBusy:boolean,unresolved:boolean;
const matches=(where:Record<string,any>)=>!!row&&Object.entries(where).every(([k,v])=>k==="meta"?isDeepStrictEqual(row!.meta,v.equals):v&&typeof v==="object"&&"lt" in v?row![k] instanceof Date&&row![k]<v.lt:v&&typeof v==="object"&&"not" in v?row![k]!==v.not:v&&typeof v==="object"&&"in" in v?v.in.includes(row![k]):row![k]===v);
const client={
 $queryRaw:async(parts:TemplateStringsArray,...args:unknown[])=>parts.join("?").includes("public.hosting_authority_")?[{ok:true}]:parts.join("?").includes('FROM "BuildResource"')?(unresolved?[{id:"copy-resource"}]:[]):parts.join("?").startsWith('UPDATE "BuildProject"')?[{id:args[0]}]:[{busy:mutationBusy}],
 $transaction:async(fn:(tx:unknown)=>Promise<unknown>)=>fn(client),
 buildProject:{findFirst:async({where}:any)=>owned&&where.codeProject.ownerId===s.ownerId&&(where.codeProject.currentVersion===undefined||where.codeProject.currentVersion===version)&&where.id===s.projectId?{id:s.projectId,hostedActivation:generation===0n?null:{generation}}:null},
 buildHostedPublicationOperation:{findFirst:async({where}:any)=>where.id?(committed?.id===where.id?committed:null):prior},
 buildRun:{findFirst:async({where,include}:any)=>{
 if(!include)return matches(where)?{...row}:null;
 if(!row||!owned)return null;
 const eligible=where.status==="queued"?row.status==="queued":where.status.in.includes(row.status)&&(!!committed||row.status==="failed"&&(!!prior||unresolved||row.summary==="Hosted publication automatic retry pending")||row.status==="running"&&(unresolved||row.summary==="Hosted publication phase: HOSTED_RUNTIME"))&&(!where.updatedAt||row.updatedAt<where.updatedAt.lt)&&(!where.summary||row.summary===where.summary);
 return eligible?{...row,buildProject:{codeProject:{ownerId:s.ownerId}}}:null;
 },create:async({data}:any)=>{if(data.provider==="zoebuild-hosted-publication-command-history-v1"){archived.push(data);return data;}if(row)throw Object.assign(Error("unique"),{code:"P2002"});row={...data,completedAt:null,startedAt:null,errorCode:null,createdAt:new Date(),updatedAt:new Date()};return {...row};},updateMany:async({where,data}:any)=>{if(!matches(where))return {count:0};row={...row,...data,updatedAt:data.updatedAt??new Date()};return {count:1};}}
} as unknown as PrismaClient;
beforeEach(()=>{
 Object.assign(process.env,env);row=null;committed=null;prior=null;archived=[];owned=true;version=1;generation=0n;mutationBusy=false;unresolved=false;
 for(const m of Object.values(h))m.mockReset();
 h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:{},specification:{requirements:{database:false}}}));
 h.build.mockReturnValue(request);h.feature.mockResolvedValue(null);h.media.mockReturnValue(false);h.compile.mockResolvedValue(execution);h.databaseCompile.mockResolvedValue(execution);h.databaseRecovery.mockResolvedValue(false);h.quiescent.mockResolvedValue(true);h.stage.mockResolvedValue(ref);h.read.mockResolvedValue(bytes);h.localStore.mockReturnValue({read:h.read});h.hostname.mockResolvedValue("fixture.sites.zoebuild.test");h.stream.mockResolvedValue({});h.recover.mockResolvedValue(false);h.predecessor.mockResolvedValue(null);h.retainedDependency.mockResolvedValue(vi.fn(async()=>({})));
 h.publish.mockImplementation(async(_client,_scope,_generation,_ref,_bytes,dependencies,operationId)=>{await dependencies(new AbortController().signal);committed={id:operationId};prior=null;return {state:"completed",operation:{operationId},generation:_generation+1n};});
});
afterEach(()=>{for(const k of Object.keys(env))if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k];});
test("durable HTTP admission queues one exact source without compiling or provisioning",async()=>{
 const first=await enqueueHostedPublication(client,s),second=await enqueueHostedPublication(client,s);assert.deepEqual(first,second);assert.equal(first.status,"queued");assert.equal(row?.meta.snapshotSha256,snapshotSha256);assert.equal(h.compile.mock.calls.length,0);assert.equal(h.hostname.mock.calls.length,0);
});
test("denies foreign owner, unowned project, revoked payment and unpublished media",async()=>{
 await assert.rejects(enqueueHostedPublication(client,{...s,ownerId:"other-owner"}));owned=false;await assert.rejects(enqueueHostedPublication(client,s));owned=true;h.feature.mockResolvedValue({code:"denied"});await assert.rejects(enqueueHostedPublication(client,s));h.feature.mockResolvedValue(null);h.media.mockReturnValue(true);await assert.rejects(enqueueHostedPublication(client,s));assert.equal(row,null);
});
test("only the independent worker can claim, and two workers dispatch exactly once",async()=>{
 const cmd=await enqueueHostedPublication(client,s);delete process.env.ZOEBUILD_GENERATION_WORKER_PROCESS;await assert.rejects(advanceHostedPublication(client));process.env.ZOEBUILD_GENERATION_WORKER_PROCESS="1";
 await Promise.all([advanceHostedPublication(client),advanceHostedPublication(client)]);assert.equal(h.compile.mock.calls.length,1);assert.equal(h.publish.mock.calls.length,1);assert.equal(h.stream.mock.calls.length,1);assert.equal((await readHostedPublicationCommand(client,s))?.status,"succeeded");assert.equal(h.publish.mock.calls[0][6],row?.meta.operationId);assert.equal(h.compile.mock.calls[0][0].requestId,row?.meta.operationId);assert.equal(cmd.sourceVersion,1);
});
test("rejects a static or malformed Runner response before artifact staging",async()=>{
 for(const response of [{ok:true,result:{artifact:{type:"static-directory"}}},null,{ok:true,result:{}}]){
  await enqueueHostedPublication(client,s);h.compile.mockResolvedValue(response);await advanceHostedPublication(client);
  assert.equal(row?.status,"failed");assert.equal(h.stage.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
 }
});
test("does not dispatch an invalid dependency export ticket",async()=>{
 await enqueueHostedPublication(client,s);h.compile.mockResolvedValue({...execution,result:{...execution.result,dependencyExportTicket:{signature:"fixture"}}});await advanceHostedPublication(client);
 assert.equal(row?.status,"failed");assert.equal(h.publish.mock.calls.length,0);
});
test("a changed saved revision fails before compilation",async()=>{
 await enqueueHostedPublication(client,s);version=2;await advanceHostedPublication(client);assert.equal(row?.status,"failed");assert.equal(h.compile.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});
test("rejects same-version source drift and bad R2 readback",async()=>{
 await enqueueHostedPublication(client,s);h.build.mockReturnValue({files:[{path:"src/index.ts",content:"changed"}]});await advanceHostedPublication(client);assert.equal(h.compile.mock.calls.length,0);assert.equal(row?.status,"failed");h.build.mockReturnValue(request);await enqueueHostedPublication(client,s);h.read.mockResolvedValue(Buffer.from("tampered"));await advanceHostedPublication(client);assert.equal(h.publish.mock.calls.length,0);assert.equal(row?.status,"failed");
});
test("explicit retry is allowed for a completed compile failure with no publication journal",async()=>{
 await enqueueHostedPublication(client,s);const previous=row?.meta.operationId;h.compile.mockRejectedValue(Error("compile failure"));await advanceHostedPublication(client);assert.equal(row?.status,"failed");await advanceHostedPublication(client);assert.equal(h.compile.mock.calls.length,1);version=2;const retry=await enqueueHostedPublication(client,s);assert.equal(retry.sourceVersion,2);assert.equal(retry.status,"queued");assert.notEqual(row?.meta.operationId,previous);
});
test("ambiguous provider failure is retained and never recompiled or redispatched",async()=>{
 await enqueueHostedPublication(client,s);h.publish.mockImplementation(async()=>{prior={id:row!.meta.operationId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:BigInt(row!.meta.expectedGeneration),targetSourceVersion:row!.sourceVersion};throw Error("unknown outcome");});await advanceHostedPublication(client);const previous=row?.meta.operationId;assert.equal(row?.status,"failed");assert.equal((await enqueueHostedPublication(client,s)).status,"failed");await advanceHostedPublication(client);assert.equal(row?.meta.operationId,previous);assert.equal(h.compile.mock.calls.length,1);assert.equal(h.publish.mock.calls.length,1);
});
test("records sanitized exact controller fence codes instead of unconfirmed runtime cause",async()=>{
 const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
 try{
  await enqueueHostedPublication(client,s);
  h.publish.mockRejectedValue(Object.assign(new Error("Private publishing control failed"),{controllerFenceCode:"HOSTING_RESOURCE_BUDGET_EXHAUSTED"}));
  await advanceHostedPublication(client);
  assert.equal(row?.status,"failed");
  assert.equal(row?.errorCode,"HOSTED_PUBLICATION_HOSTED_RUNTIME_HOSTING_RESOURCE_BUDGET_EXHAUSTED");
  assert.ok(warn.mock.calls.some(([label,data])=>label==="[ZOE-HOSTED-PUBLICATION-FAILURE]"&&data.code==="HOSTING_RESOURCE_BUDGET_EXHAUSTED"));
  assert.equal(JSON.stringify(warn.mock.calls).includes("Private publishing control failed"),false);
 }finally{warn.mockRestore();}
});
test("a different or foreign pending operation cannot reset a completed command",async()=>{
 await enqueueHostedPublication(client,s);h.compile.mockRejectedValue(Error("compile failure"));await advanceHostedPublication(client);
 const previous=row!.meta.operationId;
 const exact={id:previous,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,targetSourceVersion:1};
 for(const bad of [{...exact,id:"another-operation"},{...exact,requestedByOwnerId:"foreign-owner"},{...exact,expectedGeneration:1n},{...exact,targetSourceVersion:2},{...exact,action:"rollback"}]){
  prior=bad;await assert.rejects(enqueueHostedPublication(client,s),/HOSTED_PUBLICATION_COMMAND_DENIED/);assert.equal(row!.meta.operationId,previous);assert.equal(row!.status,"failed");
 }
 assert.equal(h.publish.mock.calls.length,0);
});
test("an explicit new publication uses the committed nonzero generation",async()=>{
 await enqueueHostedPublication(client,s);await advanceHostedPublication(client);assert.equal(row!.status,"succeeded");
 const previous=row!.meta.operationId;generation=1n;version=2;
 const next=await enqueueHostedPublication(client,s);assert.equal(next.status,"queued");assert.equal(next.sourceVersion,2);assert.equal(row!.meta.expectedGeneration,"1");assert.notEqual(row!.meta.operationId,previous);
 await advanceHostedPublication(client);assert.equal(row!.status,"succeeded");assert.equal(h.publish.mock.calls.length,2);assert.equal(h.publish.mock.calls[1]?.[2],1n);
});
test("worker interruption after journal commit reconciles without another provider request",async()=>{
 await enqueueHostedPublication(client,s);row={...row,status:"running"};committed={id:row.meta.operationId};await advanceHostedPublication(client);assert.equal(row?.status,"succeeded");assert.equal(h.publish.mock.calls.length,0);assert.equal(h.compile.mock.calls.length,0);
});
test("interrupted uncommitted claim is never silently replayed",async()=>{
 await enqueueHostedPublication(client,s);row={...row,status:"running"};await advanceHostedPublication(client);assert.equal(row?.status,"running");assert.equal(h.compile.mock.calls.length,0);
});
test("worker derives the customer from the database relation and refuses a forged journal owner",async()=>{
 await enqueueHostedPublication(client,s);row={...row,meta:{...row!.meta,ownerId:"other-owner"}};
 await assert.rejects(advanceHostedPublication(client));assert.equal(h.compile.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});
test("worker shutdown drains the admitted command instead of cancelling it",async()=>{
 await enqueueHostedPublication(client,s);let release!:()=>void;const wait=new Promise<void>(r=>{release=r;});let entered!:()=>void;const started=new Promise<void>(r=>{entered=r;});h.compile.mockImplementation(async()=>{entered();await wait;return execution;});const supervisor=startHostedPublicationSupervisor(client);await started;const stopping=supervisor.stop();release();await stopping;assert.equal(row?.status,"succeeded");assert.equal(h.publish.mock.calls.length,1);
});

test("a stalled publication does not block a second customer's queued work",async()=>{
 const second={projectId:"project-second",ownerId:"owner-second"};
 const scopes=[s,second],rows:Record<string,any>[]=[];
 const owns=(w:any)=>scopes.some(scope=>w.id===scope.projectId&&w.codeProject.ownerId===scope.ownerId&&(w.codeProject.currentVersion===undefined||w.codeProject.currentVersion===1));
 const match=(r:Record<string,any>,w:Record<string,any>)=>Object.entries(w).every(([k,v])=>k==="meta"?isDeepStrictEqual(r.meta,v.equals):v&&typeof v==="object"&&"not" in v?r[k]!==v.not:v&&typeof v==="object"&&"in" in v?v.in.includes(r[k]):r[k]===v);
 const multi={
  $queryRaw:async(parts:TemplateStringsArray,...args:unknown[])=>parts.join("?").includes('FROM "BuildResource"')?[]:parts.join("?").startsWith('UPDATE "BuildProject"')?[{id:args[0]}]:[{busy:false}],
  $transaction:async(fn:(tx:unknown)=>Promise<unknown>)=>fn(multi),
  buildProject:{findFirst:async({where}:any)=>owns(where)?{id:where.id,hostedActivation:null}:null},
  buildHostedPublicationOperation:{findFirst:async()=>null},
  buildRun:{
   create:async({data}:any)=>{const r={...data,completedAt:null,errorCode:null,startedAt:null};rows.push(r);return {...r};},
   findFirst:async({where,include}:any)=>{
    if(!include){const r=rows.find(r=>match(r,where));return r?{...r}:null;}
    const r=rows.find(r=>where.status==="queued"&&r.status==="queued");
    return r?{...r,buildProject:{codeProject:{ownerId:scopes.find(scope=>scope.projectId===r.buildProjectId)!.ownerId}}}:null;
   },
   updateMany:async({where,data}:any)=>{const r=rows.find(r=>match(r,where));if(!r)return {count:0};Object.assign(r,data);return {count:1};}
  }
 } as unknown as PrismaClient;
 await enqueueHostedPublication(multi,s);await enqueueHostedPublication(multi,second);
 rows[0]!.status="running";
 h.publish.mockImplementation(async(_client,scope,_generation,_ref,_bytes,dependencies,operationId)=>{
  assert.equal(scope.ownerId,second.ownerId);assert.equal(scope.projectId,second.projectId);
  await dependencies(new AbortController().signal);return {state:"completed",operation:{operationId},generation:1n};
 });
 await advanceHostedPublication(multi);
 assert.equal(rows[0]!.status,"running");assert.equal(rows[1]!.status,"succeeded");
 assert.equal(h.compile.mock.calls.length,1);assert.equal(h.compile.mock.calls[0][0].actorKey,`u:${sha(second.ownerId)}`);
});

test("a failed command reconciles the exact operation without a second build",async()=>{
 await enqueueHostedPublication(client,s);
 h.publish.mockImplementation(async()=>{prior={id:row!.meta.operationId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,targetSourceVersion:1};throw Error("unknown outcome");});
 await advanceHostedPublication(client);const original=row!.meta.operationId;
 row={...row,updatedAt:new Date(Date.now()-60_000)};
 h.recover.mockResolvedValueOnce(true);
 await advanceHostedPublication(client);
 assert.equal(row!.status,"succeeded");assert.equal(h.compile.mock.calls.length,1);assert.equal(h.publish.mock.calls.length,1);
 assert.equal(h.recover.mock.calls[0]?.[2].operationId,original);assert.equal(h.recover.mock.calls[0]?.[2].snapshotSha256,snapshotSha256);
});

test("missing runtime dependency configuration leaves publication queued without provider work",async()=>{
 await enqueueHostedPublication(client,s);delete process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT;
 await advanceHostedPublication(client);assert.equal(row?.status,"queued");assert.equal(h.compile.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});

test("fresh recovery attestation reads but never overwrites the original bundle",async()=>{
 await enqueueHostedPublication(client,s);
 h.publish.mockImplementation(async()=>{prior={id:row!.meta.operationId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,targetSourceVersion:1};throw Error("unknown outcome");});
 await advanceHostedPublication(client);row={...row,updatedAt:new Date(Date.now()-60_000)};
 const expected={...ref,artifactSha256:"a".repeat(64)};h.stage.mockImplementation(async({store}:any)=>{await store.putIfAbsent({key:ref.objectKey,bytes,sha256:ref.objectSha256});return expected;});
 h.recover.mockImplementation(async(_client,_scope,_expected,_store,renew)=>{const dependencies=await renew(expected);await dependencies(new AbortController().signal);return true;});
 await advanceHostedPublication(client);assert.equal(row!.status,"succeeded");assert.equal(h.compile.mock.calls.length,2);assert.equal(h.compile.mock.calls[1][0].requestId,row!.meta.operationId);assert.equal(h.publish.mock.calls.length,1);
});
test("failed database recovery renews only the retained dependency stream without rebuilding",async()=>{
 h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:{},specification:{requirements:{database:true}}}));
 await enqueueHostedPublication(client,s);
 h.publish.mockImplementation(async()=>{prior={id:row!.meta.operationId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,targetSourceVersion:1};throw Error("unknown outcome");});
 await advanceHostedPublication(client);row={...row,updatedAt:new Date(Date.now()-60_000)};
 const expected={...ref,kind:"node-server-bundle-v1" as const,ownerId:s.ownerId,buildProjectId:s.projectId,sourceVersion:1,artifactSha256:"a".repeat(64)},retainedBundle=Buffer.from("retained bundle");
 let received:unknown;
 h.recover.mockImplementation(async(_client,_scope,_expected,_store,renew)=>{
  const dependencies=await renew(expected,retainedBundle);received=dependencies;await dependencies(new AbortController().signal);return true;
 });
 await advanceHostedPublication(client);
 assert.equal(row!.status,"succeeded");assert.equal(h.compile.mock.calls.length,0);
 assert.equal(h.databaseCompile.mock.calls.length,1);assert.equal(h.retainedDependency.mock.calls.length,1);
 assert.equal(h.retainedDependency.mock.calls[0]?.[0].bundle,retainedBundle);
 assert.equal(h.retainedDependency.mock.calls[0]?.[0].expected,expected);
 assert.equal(h.retainedDependency.mock.calls[0]?.[0].request,request);
 assert.equal(received instanceof Function,true);
});
test("fresh recovery refuses a different candidate without dependency dispatch",async()=>{
 await enqueueHostedPublication(client,s);
 h.publish.mockImplementation(async()=>{prior={id:row!.meta.operationId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,targetSourceVersion:1};throw Error("unknown outcome");});
 await advanceHostedPublication(client);row={...row,updatedAt:new Date(Date.now()-60_000)};
 const expected={...ref,artifactSha256:"a".repeat(64)};h.stage.mockImplementation(async({store}:any)=>{await store.putIfAbsent({key:"different",bytes,sha256:ref.objectSha256});return expected;});
 h.recover.mockImplementation(async(_client,_scope,_expected,_store,renew)=>{await renew(expected);return true;});
 await advanceHostedPublication(client);assert.equal(row!.status,"failed");assert.equal(h.stream.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,1);
});

test("a newer saved revision queues an exact eligible replacement and archives the failed command",async()=>{
 await enqueueHostedPublication(client,s);
 const previous=row!.meta.operationId;
 h.publish.mockImplementationOnce(async()=>{prior={id:previous,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,targetSourceVersion:1};throw Error("unstarted failure");});
 await advanceHostedPublication(client);assert.equal(row?.status,"failed");version=2;
 assert.equal((await enqueueHostedPublication(client,s)).status,"failed");assert.equal(archived.length,0);
 h.predecessor.mockResolvedValue({evidence:{snapshotSha256}});
 const replacement=await enqueueHostedPublication(client,s);
 assert.equal(replacement.sourceVersion,2);assert.equal(replacement.status,"queued");assert.equal(row!.meta.supersedes,previous);assert.notEqual(row!.meta.operationId,previous);
 assert.equal(archived.length,1);assert.equal(archived[0]?.meta.operationId,previous);assert.equal(archived[0]?.status,"failed");
 assert.equal(h.publish.mock.calls.length,1);
 await advanceHostedPublication(client);assert.equal(h.publish.mock.calls[1]?.[7],previous);assert.equal(row?.status,"succeeded");
});

test.each([true,false])("a rate-limited superseding build retries only with a still-eligible predecessor (%s)",async eligible=>{
 await enqueueHostedPublication(client,s);const predecessor=row!.meta.operationId;
 h.publish.mockImplementationOnce(async()=>{prior={id:predecessor,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,targetSourceVersion:1};throw Error("unstarted failure");});
 await advanceHostedPublication(client);version=2;h.predecessor.mockResolvedValue({evidence:{snapshotSha256}});
 await enqueueHostedPublication(client,s);const replacement=row!.meta.operationId;
 h.compile.mockRejectedValueOnce(Object.assign(Error("busy"),{status:429,code:"ZOEBUILD_BUILD_CAPACITY_EXHAUSTED"}));
 await advanceHostedPublication(client);
 assert.equal(row!.errorCode,"HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNNER_RATE_LIMITED");
 assert.equal((await readHostedPublicationCommand(client,s))?.retry?.state,"reconciling");
 const at=Date.now()-1000;row!.meta.automaticRetry={count:0,notBeforeMs:at,deadlineMs:at+30*60_000};row!.updatedAt=new Date(Date.now()-60_000);
 h.predecessor.mockResolvedValue(eligible?{evidence:{snapshotSha256}}:null);
 await advanceHostedPublication(client);
 assert.equal(row!.status,eligible?"queued":"failed");
 assert.equal(row!.meta.supersedes,predecessor);
 assert.equal(h.publish.mock.calls.length,1);
 if(eligible){assert.notEqual(row!.meta.operationId,replacement);assert.equal(archived.length,2);await advanceHostedPublication(client);assert.equal(row!.status,"succeeded");assert.equal(h.publish.mock.calls[1]?.[7],predecessor);}
 else{assert.equal(row!.meta.operationId,replacement);assert.equal(row!.meta.automaticRetry,undefined);assert.equal(archived.length,1);}
});
test("a superseding build with an uncertain transport failure is not automatically replayed",async()=>{
 await enqueueHostedPublication(client,s);const predecessor=row!.meta.operationId;
 h.publish.mockImplementationOnce(async()=>{prior={id:predecessor,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,targetSourceVersion:1};throw Error("unstarted failure");});
 await advanceHostedPublication(client);version=2;h.predecessor.mockResolvedValue({evidence:{snapshotSha256}});await enqueueHostedPublication(client,s);
 h.compile.mockRejectedValueOnce(Error("Runner fetch failed for /build/jobs/production-build"));await advanceHostedPublication(client);
 assert.equal(row!.status,"failed");assert.equal(row!.meta.automaticRetry,undefined);assert.equal(h.publish.mock.calls.length,1);
});

test("reads the actual persisted production stages while work is running",async()=>{
 await enqueueHostedPublication(client,s);
 assert.equal((await readHostedPublicationCommand(client,s))?.phase,null);
 h.compile.mockImplementationOnce(async()=>{assert.equal((await readHostedPublicationCommand(client,s))?.phase,"PRODUCTION_BUILD");return execution;});
 h.stage.mockImplementationOnce(async()=>{assert.equal((await readHostedPublicationCommand(client,s))?.phase,"ARTIFACT_STORAGE");return ref;});
 h.publish.mockImplementationOnce(async(_client,_scope,_generation,_ref,_bytes,dependencies,operationId)=>{assert.equal((await readHostedPublicationCommand(client,s))?.phase,"HOSTED_RUNTIME");await dependencies(new AbortController().signal);return {state:"completed",operation:{operationId},generation:_generation+1n};});
 await advanceHostedPublication(client);
 assert.equal((await readHostedPublicationCommand(client,s))?.status,"succeeded");assert.equal((await readHostedPublicationCommand(client,s))?.phase,null);
});

test("unresolved production mutation prevents publication enqueue",async()=>{mutationBusy=true;await assert.rejects(enqueueHostedPublication(client,s),/HOSTED_PUBLICATION_COMMAND_DENIED/);assert.equal(row,null);mutationBusy=false;assert.equal((await enqueueHostedPublication(client,s)).status,"queued");});

test("records bounded production build diagnostics without replay or raw error prose",async()=>{
 await enqueueHostedPublication(client,s);
 h.compile.mockRejectedValue(Object.assign(Error("secret fixture"),{buildDiagnostic:{stage:"build",category:"out-of-memory"}}));
 await advanceHostedPublication(client);
 assert.equal(row?.errorCode,"HOSTED_PUBLICATION_PRODUCTION_BUILD_BUILD_OUT_OF_MEMORY");
 assert.equal(h.publish.mock.calls.length,0);
 assert.equal(JSON.stringify(row).includes("secret fixture"),false);
});
test.each(["APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED","APP_DATABASE_MIGRATION_COMPLETION_UNCONFIRMED","APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED"] as const)("preserves closed database failure category %s",async(code)=>{
 h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:{},specification:{requirements:{database:true}}}));
 await enqueueHostedPublication(client,s);
 h.databaseCompile.mockRejectedValueOnce(Object.assign(Error("private detail"),{code,status:409}));
 await advanceHostedPublication(client);
 assert.equal(row?.errorCode,"HOSTED_PUBLICATION_PRODUCTION_BUILD_"+code.replace("APP_",""));
 assert.equal(h.publish.mock.calls.length,0);
 assert.equal(JSON.stringify(row).includes("private detail"),false);
});
test("identifies a failed smoke stage before dependency export",async()=>{
 await enqueueHostedPublication(client,s);
 h.compile.mockResolvedValue({...execution,result:{...execution.result,runtimeSmoke:{state:"failed",stage:"ssr"}}});
 await advanceHostedPublication(client);
 assert.equal(row?.errorCode,"HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_SSR");
 assert.equal(h.stage.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});

test.each([
 ["BROWSER_REQUEST_POLICY_BLOCKED","BROWSER_REQUEST_POLICY_BLOCKED"],
 ["BROWSER_POLICY_NAVIGATION","BROWSER_POLICY_NAVIGATION"],
 ["BROWSER_POLICY_METHOD","BROWSER_POLICY_METHOD"],
 ["BROWSER_POLICY_ENDPOINT","BROWSER_POLICY_ENDPOINT"],
 ["BROWSER_POLICY_REQUEST_SHAPE","BROWSER_POLICY_REQUEST_SHAPE"],
 ["BROWSER_PAGE_EXCEPTION","BROWSER_PAGE_EXCEPTION"],
 ["BROWSER_RENDERER_UNAVAILABLE","BROWSER_RENDERER_UNAVAILABLE"],
 ["untrusted private diagnostic","BROWSER"],
 [undefined,"BROWSER"],
] as const)("records only closed browser diagnostics (%s) and blocks publication",async(browserDiagnostic,expected)=>{
 await enqueueHostedPublication(client,s);
 h.compile.mockResolvedValue({...execution,result:{...execution.result,artifact:{...execution.result.artifact,sha256:sha(bytes)},runtimeSmoke:{state:"failed",stage:"browser",artifactSha256:sha(bytes),browserDiagnostic}}});
 await advanceHostedPublication(client);
 assert.equal(row?.errorCode,"HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_"+expected);
 assert.equal(row?.status,"failed");assert.equal(h.stage.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);assert.equal(h.compile.mock.calls.length,1);
 assert.equal(JSON.stringify(row).includes("untrusted private diagnostic"),false);
});


test("active build admission binds the exact running publication and saved database requirement",async()=>{
 h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:{},specification:{requirements:{database:true}}}));
 await enqueueHostedPublication(client,s);
 const input={...s,operationId:row!.meta.operationId,sourceVersion:version,snapshotSha256};
 assert.equal(await readActiveHostedPublicationBuild(client,input),null);
 h.databaseCompile.mockImplementationOnce(async()=>{
  const admitted=await readActiveHostedPublicationBuild(client,input);
  assert.equal(admitted?.databaseRequired,true);assert.equal(admitted?.operationId,input.operationId);assert.equal(admitted?.expectedGeneration,"0");
  assert.deepEqual(admitted?.request,request);
  for(const invalid of [{ownerId:"other-owner"},{projectId:"other-project"},{operationId:"other-operation"},{sourceVersion:2},{snapshotSha256:"f".repeat(64)}])assert.equal(await readActiveHostedPublicationBuild(client,{...input,...invalid}),null);
  generation=1n;assert.equal(await readActiveHostedPublicationBuild(client,input),null);generation=0n;
  h.feature.mockImplementation(async(_owner,feature)=>feature==="database"?{code:"denied"}:null);
  assert.equal(await readActiveHostedPublicationBuild(client,input),null);h.feature.mockResolvedValue(null);
  return execution;
 });
 await advanceHostedPublication(client);assert.equal(row?.status,"succeeded");assert.equal(h.databaseCompile.mock.calls.length,1);assert.equal(h.compile.mock.calls.length,0);assert.equal(await readActiveHostedPublicationBuild(client,input),null);
});
test("saved Prisma source overrides stale false planning metadata and uses the isolated lane",async()=>{
 const files=[...request.files,{path:"prisma.config.ts",content:"config"},{path:"prisma/schema.prisma",content:"schema"},{path:"prisma/migrations/init/migration.sql",content:"migration"}];
 h.build.mockReturnValue({...request,files});
 await enqueueHostedPublication(client,s);
 const digest=sha(JSON.stringify({files,binaryFiles:[]}));
 h.stage.mockResolvedValue({...ref,snapshotSha256:digest});
 h.databaseCompile.mockImplementationOnce(async()=>{
  const admitted=await readActiveHostedPublicationBuild(client,{...s,operationId:row!.meta.operationId,sourceVersion:version,snapshotSha256:digest});
  assert.equal(admitted?.databaseRequired,true);
  assert.deepEqual(admitted?.request.files,files);
  return execution;
 });
 await advanceHostedPublication(client);
 assert.equal(row?.status,"succeeded");assert.equal(h.databaseCompile.mock.calls.length,1);assert.equal(h.compile.mock.calls.length,0);
});
test("database entitlement is still required for a stale false full-stack specification",async()=>{
 h.build.mockReturnValue({...request,files:[...request.files,{path:"package.json",content:REGISTERED_FULLSTACK_MANIFEST}]});
 h.feature.mockImplementation(async(_owner,feature)=>feature==="database"?{code:"denied"}:null);
 await assert.rejects(enqueueHostedPublication(client,s));
 assert.equal(row,null);assert.equal(h.compile.mock.calls.length,0);assert.equal(h.databaseCompile.mock.calls.length,0);
});
test("failed inferred database build cannot fall back to the ordinary lane",async()=>{
 h.build.mockReturnValue({...request,files:[...request.files,{path:"prisma/schema.prisma",content:"schema"}]});
 await enqueueHostedPublication(client,s);
 h.databaseCompile.mockRejectedValueOnce(Error("isolated verification failed"));
 await advanceHostedPublication(client);
 assert.equal(row?.status,"failed");assert.equal(h.databaseCompile.mock.calls.length,1);assert.equal(h.compile.mock.calls.length,0);assert.equal(h.stage.mock.calls.length,0);
});
test("rechecks publication identity after the saved source is read",async()=>{
 await enqueueHostedPublication(client,s);
 h.hostname.mockImplementationOnce(async()=>{
  h.saved.mockImplementationOnce(async()=>{
   row={...row,meta:{...row!.meta,operationId:"other-operation"}};
   return {sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:{},specification:{requirements:{database:false}}};
  });
  return "fixture.sites.zoebuild.test";
 });
 await advanceHostedPublication(client);assert.equal(h.compile.mock.calls.length,0);assert.equal(h.stage.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});
test("database access revoked after hostname preparation prevents Runner dispatch",async()=>{
 h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:{},specification:{requirements:{database:true}}}));
 await enqueueHostedPublication(client,s);
 h.hostname.mockImplementationOnce(async()=>{
  h.feature.mockImplementation(async(_owner,feature)=>feature==="database"?{code:"denied"}:null);
  return "fixture.sites.zoebuild.test";
 });
 await advanceHostedPublication(client);assert.equal(row?.status,"failed");assert.equal(h.compile.mock.calls.length,0);assert.equal(h.stage.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});
test("source bytes changed after hostname preparation prevent Runner dispatch",async()=>{
 await enqueueHostedPublication(client,s);
 h.hostname.mockImplementationOnce(async()=>{
  h.build.mockReturnValue({files:[{path:"src/index.ts",content:"changed after hostname"}]});
  return "fixture.sites.zoebuild.test";
 });
 await advanceHostedPublication(client);assert.equal(row?.status,"failed");assert.equal(h.compile.mock.calls.length,0);assert.equal(h.stage.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});

test("a database publication verification failure never falls back to an ordinary build",async()=>{
 h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:{},specification:{requirements:{database:true}}}));
 await enqueueHostedPublication(client,s);h.databaseCompile.mockImplementationOnce(async()=>{throw Error("isolated verification failed");});await advanceHostedPublication(client);
 assert.equal(row?.status,"failed");assert.equal(h.databaseCompile.mock.calls.length,1);assert.equal(h.compile.mock.calls.length,0);assert.equal(h.stage.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});


test("retains the failed command and exact attempt until the isolated copy is retired",async()=>{
 await enqueueHostedPublication(client,s);const original=row!.meta.operationId;
 h.compile.mockRejectedValueOnce(Error("copy failure"));await advanceHostedPublication(client);unresolved=true;
 version=2;assert.equal((await enqueueHostedPublication(client,s)).status,"failed");assert.equal(row!.meta.operationId,original);
 row={...row,updatedAt:new Date(Date.now()-60_000)};
 h.databaseRecovery.mockImplementationOnce(async(_client,scope,_generation,fence)=>{assert.equal(scope.attemptId,original);assert.equal(await fence.seal(),true);assert.equal(await fence.authorized(),true);unresolved=false;return true;});
 await advanceHostedPublication(client);assert.equal(h.recover.mock.calls.length,0);assert.equal(h.compile.mock.calls.length,1);
 assert.equal((await enqueueHostedPublication(client,s)).status,"queued");assert.notEqual(row!.meta.operationId,original);
});
test("seals an abandoned production build without treating cleanup as publication success",async()=>{
 await enqueueHostedPublication(client,s);const original=row!.meta.operationId;
 row={...row,status:"running",summary:"Hosted publication phase: PRODUCTION_BUILD"};unresolved=true;
 h.databaseRecovery.mockImplementationOnce(async(_client,scope,_generation,fence)=>{assert.equal(scope.attemptId,original);assert.equal(await fence.seal(),true);assert.equal(await fence.authorized(),true);return true;});
 await advanceHostedPublication(client);assert.equal(row!.status,"failed");assert.equal(row!.meta.operationId,original);assert.equal(h.compile.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});

test.each([
 {label:"classified timeout",failure:{code:"BUILD_RUNNER_STEP_TIMEOUT"}},
 {label:"Runner HTTP 429",failure:{status:429}},
 {label:"Runner maintenance",failure:{code:"PREVIEW_MAINTENANCE"}},
 {label:"Runner infrastructure failure",failure:{code:"RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED"}},
 {label:"Runner lost response",failure:{message:"Runner fetch failed for /build/jobs/production-build"}},
])("$label schedules one durable retry only after exact cleanup and quiescence",async({failure})=>{
 await enqueueHostedPublication(client,s);const old=row!.meta.operationId;
 h.compile.mockRejectedValueOnce(Object.assign(Error("temporary build refusal"),failure));
 await advanceHostedPublication(client);
 assert.equal(row!.status,"failed");
 assert.equal((await readHostedPublicationCommand(client,s))?.status,"running");
 assert.equal((await readHostedPublicationCommand(client,s))?.retry?.attempt,1);
 assert.equal((await enqueueHostedPublication(client,s)).status,"running");
 const pending=row!.meta.automaticRetry;
 row={...row,updatedAt:new Date(Date.now()-60_000),meta:{...row!.meta,automaticRetry:{...pending,notBeforeMs:Date.now()-1000,deadlineMs:Date.now()-1000+30*60_000}}};
 // Freeze the two times as one exact value to avoid flaky millis.
 row!.meta.automaticRetry.deadlineMs=row!.meta.automaticRetry.notBeforeMs+30*60_000;
 unresolved=true;await advanceHostedPublication(client);assert.equal(row!.meta.operationId,old);
 unresolved=false;h.quiescent.mockResolvedValueOnce(false);row!.updatedAt=new Date(Date.now()-60_000);
 await advanceHostedPublication(client);assert.equal(row!.meta.operationId,old);
 row!.updatedAt=new Date(Date.now()-60_000);await advanceHostedPublication(client);
 assert.equal(row!.status,"queued");assert.notEqual(row!.meta.operationId,old);assert.equal(archived.length,1);
 assert.equal((await readHostedPublicationCommand(client,s))?.retry?.state,"retrying");
 await advanceHostedPublication(client);assert.equal(row!.status,"succeeded");assert.equal(h.publish.mock.calls.length,1);
});
test("a changed source stops automatic retry without rebuilding",async()=>{
 await enqueueHostedPublication(client,s);const old=row!.meta.operationId;
 h.compile.mockRejectedValueOnce(Object.assign(Error("timeout"),{code:"BUILD_RUNNER_STEP_TIMEOUT"}));await advanceHostedPublication(client);
 const at=Date.now()-1000;row!.meta.automaticRetry={count:0,notBeforeMs:at,deadlineMs:at+30*60_000};row!.updatedAt=new Date(Date.now()-60_000);
 version=2;await advanceHostedPublication(client);
 assert.equal((await readHostedPublicationCommand(client,s))?.status,"failed");assert.equal(row!.meta.operationId,old);assert.equal(h.compile.mock.calls.length,1);
});
test("never automatically retries permission denial or unclassified errors",async()=>{
 await enqueueHostedPublication(client,s);
 h.compile.mockRejectedValueOnce(Object.assign(Error("denied"),{code:"APP_DATABASE_VERIFICATION_AUTHORITY_DENIED"}));await advanceHostedPublication(client);
 assert.equal((await readHostedPublicationCommand(client,s))?.status,"failed");assert.equal(row!.meta.automaticRetry,undefined);
});

test("stops after the fifth retry rather than looping indefinitely",async()=>{
 await enqueueHostedPublication(client,s);
 row!.meta={...row!.meta,automaticRetry:{count:5}};
 h.compile.mockRejectedValueOnce(Object.assign(Error("timeout"),{code:"BUILD_RUNNER_STEP_TIMEOUT"}));
 await advanceHostedPublication(client);
 const result=await readHostedPublicationCommand(client,s);
 assert.equal(result?.status,"failed");assert.equal(result?.retry?.state,"exhausted");
 assert.equal(row!.meta.automaticRetry.notBeforeMs,undefined);
});
test("expired reconciliation window ends automatic retries without dispatch",async()=>{
 await enqueueHostedPublication(client,s);const old=row!.meta.operationId;
 h.compile.mockRejectedValueOnce(Object.assign(Error("timeout"),{code:"BUILD_RUNNER_STEP_TIMEOUT"}));await advanceHostedPublication(client);
 const at=Date.now()-31*60_000;row!.meta.automaticRetry={count:0,notBeforeMs:at,deadlineMs:at+30*60_000};row!.updatedAt=new Date(Date.now()-60_000);
 await advanceHostedPublication(client);
 assert.equal(row!.meta.operationId,old);assert.equal((await readHostedPublicationCommand(client,s))?.status,"failed");
 assert.equal(h.compile.mock.calls.length,1);assert.equal(h.publish.mock.calls.length,0);
});


test("database publication waits for an existing generation owner instead of failing permanently",async()=>{
 h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:{},specification:{requirements:{database:true}}}));
 await enqueueHostedPublication(client,s);
 h.databaseCompile.mockRejectedValueOnce(Error("APP_DATABASE_PUBLICATION_OWNER_BUSY"));
 await advanceHostedPublication(client);
 assert.equal(row!.errorCode,"HOSTED_PUBLICATION_PRODUCTION_BUILD_DATABASE_OWNER_BUSY");
 assert.equal((await readHostedPublicationCommand(client,s))?.retry?.state,"reconciling");
 assert.equal(h.publish.mock.calls.length,0);
 const at=Date.now()-1000;row!.meta.automaticRetry={count:0,notBeforeMs:at,deadlineMs:at+30*60_000};row!.updatedAt=new Date(Date.now()-60_000);
 await advanceHostedPublication(client);assert.equal(row!.status,"queued");
 await advanceHostedPublication(client);assert.equal(row!.status,"succeeded");assert.equal(h.databaseCompile.mock.calls.length,2);assert.equal(h.publish.mock.calls.length,1);
});
test("expired dependency ticket retries, but never dispatches with the expired ticket",async()=>{
 await enqueueHostedPublication(client,s);
 h.compile.mockResolvedValueOnce({...execution,result:{...execution.result,dependencyExportTicket:{...ticket,expiresAtMs:Date.now()-1}}});
 await advanceHostedPublication(client);
 assert.equal(row!.errorCode,"HOSTED_PUBLICATION_PRODUCTION_BUILD_DEPENDENCY_TICKET_EXPIRED");
 assert.equal((await readHostedPublicationCommand(client,s))?.retry?.state,"reconciling");
 assert.equal(h.publish.mock.calls.length,0);
});
test("running hosted runtime reconciles only the exact provider acknowledgement",async()=>{
 await enqueueHostedPublication(client,s);const operationId=row!.meta.operationId;
 row={...row,status:"running",summary:"Hosted publication phase: HOSTED_RUNTIME",updatedAt:new Date(Date.now()-60_000)};
 h.recover.mockResolvedValueOnce(false);
 await advanceHostedPublication(client);
 assert.equal(row!.status,"running");assert.equal(h.recover.mock.calls[0]?.[2].operationId,operationId);assert.equal(h.recover.mock.calls[0]?.[5],"acknowledgement-only");
 await advanceHostedPublication(client);assert.equal(h.recover.mock.calls.length,1);
 row!.updatedAt=new Date(Date.now()-60_000);h.recover.mockResolvedValueOnce(true);
 await advanceHostedPublication(client);assert.equal(row!.status,"succeeded");assert.equal(row!.meta.operationId,operationId);
 assert.equal(h.compile.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});

test.each([
 {stage:"health",healthDiagnostic:"HEALTH_TRANSPORT_BUSY"},
 {stage:"browser",browserDiagnostic:"BROWSER_RENDERER_UNAVAILABLE"},
 {stage:"ssr",ssrDiagnostic:{code:"SSR_TRANSPORT_FAILURE",stage:"queue_capacity"}},
])("schedules existing publication recovery for bound host smoke evidence: $stage",async(diagnostic)=>{
 await enqueueHostedPublication(client,s);
 const artifactSha256=sha(bytes);
 h.compile.mockResolvedValue({...execution,result:{...execution.result,artifact:{...execution.result.artifact,sha256:artifactSha256},runtimeSmoke:{state:"failed",artifactSha256,...diagnostic}}});
 await advanceHostedPublication(client);
 assert.equal((await readHostedPublicationCommand(client,s))?.retry?.state,"reconciling");
 assert.equal(h.stage.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
});
test.each([
 {stage:"health",healthDiagnostic:"HEALTH_ENDPOINT_NOT_FOUND",bound:true},
 {stage:"health",healthDiagnostic:"HEALTH_DATABASE_UNCONFIRMED",bound:true},
 {stage:"health",healthDiagnostic:"HEALTH_TRANSPORT_BUSY",bound:false},
 {stage:"browser",browserDiagnostic:"BROWSER_RENDERER_BUSY",bound:false},
])("does not retry unbound or unclassified smoke evidence: $stage $bound",async({bound,...diagnostic})=>{
 await enqueueHostedPublication(client,s);
 const artifactSha256=sha(bytes);
 h.compile.mockResolvedValue({...execution,result:{...execution.result,artifact:{...execution.result.artifact,sha256:artifactSha256},runtimeSmoke:{state:"failed",artifactSha256:bound?artifactSha256:"0".repeat(64),...diagnostic}}});
 await advanceHostedPublication(client);
 assert.equal((await readHostedPublicationCommand(client,s))?.status,"failed");
 assert.equal((await readHostedPublicationCommand(client,s))?.retry,undefined);
 assert.equal(h.publish.mock.calls.length,0);
});


function missingHealthFixture(){
 const before={fixture:"before"},after={fixture:"after"};
 const originalRequest={...request,templateId:"tanstack-start-v1"};
 const repairedRequest={...originalRequest,files:[...request.files,{path:"src/routes/api.health.ts",content:"canonical fixture"}]};
 h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:version===1?before:after,specification:{requirements:{database:false}}}));
 h.build.mockImplementation(({workspace})=>workspace===before?originalRequest:repairedRequest);
 h.acquire.mockResolvedValue({projectId:s.projectId,check:h.check,close:h.close});
 h.check.mockResolvedValue(undefined);h.close.mockResolvedValue(undefined);
 h.restoreHealth.mockReturnValue(after);
 h.sourceWriter.mockReturnValue({saveOwnedBuildProjectSource:h.saveSource});
 h.saveSource.mockImplementation(async input=>{assert.equal(input.ownerId,s.ownerId);assert.equal(input.buildProjectId,s.projectId);assert.equal(input.baseVersion,1);assert.equal(input.workspace,after);version=2;return {sourceVersion:2,workspaceChanged:true,changed:true};});
 return {before,after,originalRequest,repairedRequest,access:{userId:s.ownerId,entitlements:[]}};
}
test("first publication restores a missing platform health file through the ordinary audited source CAS before queueing the exact repaired revision",async()=>{
 const f=missingHealthFixture();
 const supportActor={userId:"admin",targetId:s.ownerId,reason:"authorized support",sessionHash:"ab".repeat(32)};
 const command=await enqueueHostedPublication(client,s,{...f.access,supportActor});
 assert.equal(command.sourceVersion,2);assert.equal(command.status,"queued");
 assert.equal(row?.meta.snapshotSha256,sha(JSON.stringify({files:f.repairedRequest.files,binaryFiles:[]})));
 assert.equal(h.saveSource.mock.calls.length,1);assert.deepEqual(h.sourceWriter.mock.calls[0],[client,{supportActor}]);
 assert.equal(h.acquire.mock.calls.length,1);assert.equal(h.close.mock.calls.length,1);
 assert.equal(h.compile.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);
 await enqueueHostedPublication(client,s,f.access);assert.equal(h.saveSource.mock.calls.length,1);
});
test("health restoration cannot overwrite a committed release or an existing health route",async()=>{
 const f=missingHealthFixture();generation=1n;
 const command=await enqueueHostedPublication(client,s,f.access);
 assert.equal(command.sourceVersion,1);assert.equal(h.saveSource.mock.calls.length,0);assert.equal(h.close.mock.calls.length,1);
});
test("a present canonical route does not acquire the repair lock or save source",async()=>{
 const f=missingHealthFixture();h.build.mockReturnValue(f.repairedRequest);
 await enqueueHostedPublication(client,s,f.access);
 assert.equal(h.acquire.mock.calls.length,0);assert.equal(h.saveSource.mock.calls.length,0);
});
test("database-backed publication does not use the database-free health restoration",async()=>{
 const f=missingHealthFixture();h.saved.mockImplementation(async()=>({sourceVersion:version,stackId:"tanstack-start-v1",status:"draft",workspace:f.before,specification:{requirements:{database:true}}}));
 await enqueueHostedPublication(client,s,f.access);
 assert.equal(h.acquire.mock.calls.length,0);assert.equal(h.saveSource.mock.calls.length,0);
});
test("missing health restoration never saves when generation ownership is unavailable or the base CAS is rejected",async()=>{
 const f=missingHealthFixture();h.acquire.mockResolvedValueOnce(null);
 await assert.rejects(enqueueHostedPublication(client,s,f.access));assert.equal(h.saveSource.mock.calls.length,0);assert.equal(row,null);
 h.saveSource.mockRejectedValueOnce(Error("stale source"));
 await assert.rejects(enqueueHostedPublication(client,s,f.access),/stale source/);assert.equal(h.close.mock.calls.length,1);assert.equal(row,null);
});
test("unresolved production mutations and pending operations block deterministic health restoration",async()=>{
 const f=missingHealthFixture();mutationBusy=true;
 await assert.rejects(enqueueHostedPublication(client,s,f.access));assert.equal(h.saveSource.mock.calls.length,0);assert.equal(row,null);
 mutationBusy=false;prior={id:"prior-operation"};
 await assert.rejects(enqueueHostedPublication(client,s,f.access));assert.equal(h.saveSource.mock.calls.length,0);assert.equal(row,null);
});


test("remote publication is bound to the exact command",async()=>{
 process.env.ZOEBUILD_PUBLICATION_STORAGE_MODE="remote";
 const store={read:async()=>bytes,async *readChunks(){yield bytes},putChunksIfAbsent:vi.fn(),putIfAbsent:vi.fn()};
 h.remoteStore.mockReturnValue(store);
 h.stage.mockResolvedValue({...ref,objectKey:"fixture/"+sha(bytes)});
 await enqueueHostedPublication(client,s);const operationId=row!.meta.operationId;
 await advanceHostedPublication(client);
 assert.deepEqual(h.remoteStore.mock.calls[0],[{ownerId:s.ownerId,buildProjectId:s.projectId,sourceVersion:1,operationId}]);
 assert.equal(h.stage.mock.calls[0][0].store,store);assert.equal(h.localStore.mock.calls.length,0);
 assert.equal((await readHostedPublicationCommand(client,s))?.status,"succeeded");
});

test("remote publication failure never uses local R2 or dispatches publication",async()=>{
 process.env.ZOEBUILD_PUBLICATION_STORAGE_MODE="remote";
 h.remoteStore.mockImplementation(()=>{throw Error("unavailable")});
 await enqueueHostedPublication(client,s);const operationId=row!.meta.operationId;
 await advanceHostedPublication(client);
 assert.equal(h.remoteStore.mock.calls.length,1);
 assert.deepEqual(h.remoteStore.mock.calls[0],[{ownerId:s.ownerId,buildProjectId:s.projectId,sourceVersion:1,operationId}]);
 assert.equal((await readHostedPublicationCommand(client,s))?.status,"failed");
 assert.equal(h.localStore.mock.calls.length,0);assert.equal(h.publish.mock.calls.length,0);assert.equal(h.stage.mock.calls.length,0);
});
