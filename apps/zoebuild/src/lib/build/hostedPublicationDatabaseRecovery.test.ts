import assert from "node:assert/strict";
import {beforeEach,afterEach,test,vi} from "vitest";
import {deriveAppDatabaseNames,type PrismaClient} from "@zoeskoul/db";
import {publicationDatabaseBindingSha256} from "./hostedPublicationDatabasePlan";
import {verificationMigrationBindingFingerprint,verificationRuntimeBindingFingerprint} from "./standaloneVerificationMigrationJournal";
import {runtimeVerificationPlan} from "./standaloneVerificationRuntimeJournal";
import {createStandaloneRenderSmokePlan} from "./standaloneDraftVerificationPlan";
import {reconcileExpiredHostedPublicationDatabase} from "./hostedPublicationDatabaseRecovery";
const h=vi.hoisted(()=>({owner:vi.fn(),check:vi.fn(),close:vi.fn(),runner:vi.fn(),admit:vi.fn(),fence:vi.fn(),retire:vi.fn(),query:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",async original=>({...await original<typeof import("@zoeskoul/db")>(),fenceIndependentVerificationDatabase:h.fence}));
vi.mock("@zoeskoul/db/zoe-generation-ownership",()=>({acquireZoeGenerationOwnership:h.owner}));
vi.mock("./standaloneSyntheticBrowserDebug",()=>({confirmRunnerQuiescent:h.runner}));
vi.mock("../../../../zoehosting/src/publication/hostedPublicationCommand",()=>({readActiveHostedPublicationVerification:vi.fn()}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:()=>({fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async(database:string,run:(session:{query:typeof h.query})=>Promise<unknown>)=>run({query:async(sql:string)=>h.query(database,sql)} as unknown as {query:typeof h.query})}),verifyStandaloneDatabaseAdmission:h.admit,retireVerificationAllocation:h.retire}));
const scope={ownerId:"owner-fixture",projectId:"project-fixture",sourceVersion:2,attemptId:"12345678-1234-4123-8123-123456789abc",snapshotSha256:"a".repeat(64)};
const secret="fixture-only-secret-".repeat(3),priorSecret=process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
const allocationId="b".repeat(32),database=deriveAppDatabaseNames(scope.projectId,"verification",allocationId).database;
const history=[{name:"init",checksum:"c".repeat(64)}],plan={baseline:history,target:history};
function fixture(options:{terminal?:true;unexpired?:true}={}){
 const expiresAtMs=Date.now()+(options.unexpired?60000:-1000);
 const allocation={id:"copy-resource",buildProjectId:scope.projectId,provider:"zoebuild-independent-postgres-v1",type:"database",status:"ready",providerRef:allocationId,secretRef:"zoebuild-secret:v1:runtime",config:{schemaVersion:1,environment:"verification",ownerId:scope.ownerId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,publicationOperationId:scope.attemptId,snapshotSha256:scope.snapshotSha256,clusterSystemId:"123",allocationId,database,migrationSecretRef:"zoebuild-secret:v1:migration",expiresAtMs,existingDataVerification:plan}};
 const publicationBindingSha256=publicationDatabaseBindingSha256(scope,"0",history),binding=verificationMigrationBindingFingerprint(scope,{id:allocation.id,providerRef:allocationId,secretRef:allocation.secretRef,migrationSecretRef:allocation.config.migrationSecretRef,database,clusterSystemId:"123",expiresAtMs},secret,plan,publicationBindingSha256),runtimePlan=runtimeVerificationPlan(createStandaloneRenderSmokePlan());
 const common={buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,status:"running",errorCode:null as string|null,completedAt:null as Date|null};
 const identity={ownerId:scope.ownerId,resourceId:allocation.id,snapshotSha256:scope.snapshotSha256};
 const runs=[{...common,id:`copy:${scope.attemptId}`,provider:"zoebuild-existing-data-copy-v1",operation:"migrate",status:"succeeded",completedAt:new Date(expiresAtMs-200),meta:{...identity,kind:"zoebuild-existing-data-copy-v1",allocationId,plan}},
 {...common,id:scope.attemptId,provider:"zoebuild-verification-migration-v1",operation:"migrate",status:"succeeded",completedAt:new Date(expiresAtMs-100),meta:{...identity,kind:"zoebuild-verification-migration-v1",bindingFingerprint:binding,history}},
 {...common,id:`runtime:${scope.attemptId}`,provider:"zoebuild-verification-runtime-v1",operation:"test",meta:{...identity,kind:"zoebuild-verification-runtime-v1",operationId:scope.attemptId,publicationBindingSha256,bindingFingerprint:verificationRuntimeBindingFingerprint(binding,runtimePlan,secret),browserSha256:runtimePlan.browserSha256,apiSha256:runtimePlan.apiSha256,readbackSha256:runtimePlan.readbackSha256,verificationMode:runtimePlan.verificationMode}}];
 const state={present:true,duplicate:false,owned:true,clock:new Date(),cas:true,sealed:options.terminal===true};
 const seal=vi.fn(async()=>{state.sealed=true;return true;}),authorized=vi.fn(async()=>state.sealed);
 const update=vi.fn(async({where,data}:{where:{id:string};data:Record<string,unknown>})=>{const r=runs.find(x=>x.id===where.id);if(!r||!state.cas)return {count:0};Object.assign(r,data);return {count:1};});
 const tx={buildResource:{findMany:async()=>state.present&&allocation.status!=="deleted"?(state.duplicate?[structuredClone(allocation),structuredClone(allocation)]:[structuredClone(allocation)]):[]},buildProject:{findFirst:async()=>state.owned?{id:scope.projectId}:null},buildRun:{findMany:async()=>structuredClone(runs),updateMany:update},$queryRaw:async()=>[{now:state.clock}]};
 const client={...tx,$transaction:async(fn:(v:typeof tx)=>Promise<unknown>)=>{const before=structuredClone(runs);try{return await fn(tx);}catch(e){runs.splice(0,runs.length,...before);throw e;}}} as unknown as PrismaClient;
 h.retire.mockImplementation(async(input:{scope:typeof scope;resourceId:string;authorize:(v:typeof scope)=>Promise<boolean>})=>{assert.deepEqual(input.scope,scope);assert.equal(input.resourceId,allocation.id);assert.equal(await input.authorize(scope),true);assert.equal(await input.authorize({...scope,ownerId:"foreign"}),false);allocation.status="deleted";});
 return {allocation,runs,state,seal,authorized,update,run:()=>reconcileExpiredHostedPublicationDatabase(client,scope,"0",{seal,authorized,...(options.terminal?{terminalAlreadyFailed:true as const}:{})})};
}
beforeEach(()=>{process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET=secret;for(const m of Object.values(h))m.mockReset();h.owner.mockResolvedValue({check:h.check,close:h.close});h.runner.mockResolvedValue(true);h.query.mockImplementation(async(db:string,sql:string)=>({rows:sql.includes("pg_stat_activity")?[{active:"0"}]:[{db,sid:"123",writable:true,direct:true,admin:true}]}));});
afterEach(()=>{if(priorSecret===undefined)delete process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;else process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET=priorSecret;});
test("retires only the expired exact isolated copy, preserving successful journals",async()=>{
 const f=fixture(),migration=structuredClone(f.runs[1]),copy=structuredClone(f.runs[0]);assert.equal(await f.run(),true);assert.equal(f.allocation.status,"deleted");assert.deepEqual(f.runs[0],copy);assert.equal(f.runs[2]!.status,"canceled");assert.deepEqual(f.runs[1],migration);assert.equal(h.fence.mock.calls.length,1);assert.equal(h.retire.mock.calls.length,1);assert.equal(h.close.mock.calls.length,1);assert.equal(await f.run(),false);assert.equal(h.retire.mock.calls.length,1);
});
test("absent allocation permits the existing recovery lane without any database action",async()=>{const f=fixture();f.state.present=false;assert.equal(await f.run(),false);assert.equal(h.owner.mock.calls.length,0);assert.equal(h.retire.mock.calls.length,0);});
test.each(["unexpired","clock","provisioning","deleting","duplicate","owner","environment","snapshot","cluster","attempt","binding","copy-plan","foreign-journal","busy","runner","sessions","seal","revoked","cas","fence"])("retains without retirement when %s is uncertain",async mode=>{
 const f=fixture();
 switch(mode){
  case "unexpired":f.allocation.config.expiresAtMs=Date.now()+60000;break;
  case "clock":f.state.clock=new Date(0);break;
  case "provisioning":f.allocation.status="provisioning";break;
  case "deleting":f.allocation.status="deleting";break;
  case "duplicate":f.state.duplicate=true;break;
  case "owner":f.state.owned=false;break;
  case "environment":f.allocation.config.environment="production";break;
  case "snapshot":f.allocation.config.snapshotSha256="d".repeat(64);break;
  case "cluster":f.allocation.config.clusterSystemId="456";break;
  case "attempt":f.allocation.config.attemptId="foreign";break;
  case "binding":Object.assign(f.runs[2]!.meta,{bindingFingerprint:"d".repeat(64)});break;
  case "copy-plan":Object.assign(f.runs[0]!.meta,{plan:{baseline:[],target:history}});break;
  case "foreign-journal":f.runs[0]!.meta.ownerId="foreign";break;
  case "busy":h.owner.mockResolvedValue(null);break;
  case "runner":h.runner.mockResolvedValue(false);break;
  case "sessions":h.query.mockResolvedValue({rows:[{active:"1"}]});break;
  case "seal":f.seal.mockResolvedValue(false);break;
  case "revoked":f.authorized.mockResolvedValue(false);break;
  case "cas":f.state.cas=false;break;
  case "fence":h.fence.mockRejectedValue(Error("unknown"));break;
 }
 assert.equal(await f.run(),true);assert.equal(h.retire.mock.calls.length,0);assert.equal(f.runs[0]!.status,"succeeded");assert.equal(f.runs[2]!.status,"running");if(!["cas","fence"].includes(mode))assert.equal(h.fence.mock.calls.length,0);
});
test("a partially completed physical retirement is never retried automatically",async()=>{
 const f=fixture();h.retire.mockImplementationOnce(async()=>{f.allocation.status="deleting";throw Error("ambiguous retirement");});assert.equal(await f.run(),true);assert.equal(f.allocation.status,"deleting");assert.equal(await f.run(),true);assert.equal(h.retire.mock.calls.length,1);assert.equal(h.fence.mock.calls.length,1);
});

test("reconciles an interrupted copy without pretending it completed",async()=>{
 const f=fixture();f.runs.splice(1);Object.assign(f.runs[0]!,{status:"running",completedAt:null});assert.equal(await f.run(),true);assert.equal(f.runs[0]!.status,"canceled");assert.equal(f.allocation.status,"deleted");
});
test("retains an impossible child-journal sequence",async()=>{
 const f=fixture();Object.assign(f.runs[0]!,{status:"running",completedAt:null});assert.equal(await f.run(),true);assert.equal(h.fence.mock.calls.length,0);assert.equal(h.retire.mock.calls.length,0);
});

test("retains the fenced allocation when the second Runner proof is unavailable",async()=>{
 const f=fixture();h.runner.mockImplementationOnce(async()=>true).mockResolvedValue(false);assert.equal(await f.run(),true);assert.equal(h.fence.mock.calls.length,1);assert.equal(h.retire.mock.calls.length,0);assert.equal(f.runs[2]!.status,"running");
});
test("loss of the canonical ownership capability blocks physical retirement",async()=>{
 const f=fixture();h.check.mockImplementationOnce(async()=>undefined).mockRejectedValue(Error("ownership lost"));assert.equal(await f.run(),true);assert.equal(h.fence.mock.calls.length,0);assert.equal(h.retire.mock.calls.length,0);assert.equal(h.close.mock.calls.length,1);
});

test("already terminal command can retire an unexpired isolated copy after exact quiescence proof",async()=>{const f=fixture({terminal:true,unexpired:true});assert.equal(await f.run(),true);assert.equal(f.allocation.status,"deleted");assert.equal(f.runs[2]!.status,"canceled");assert.equal(h.runner.mock.calls.length,2);});
test("nonterminal command cannot retire an unexpired isolated copy",async()=>{const f=fixture({unexpired:true});assert.equal(await f.run(),true);assert.equal(h.fence.mock.calls.length,0);assert.equal(f.allocation.status,"ready");});
test("early retirement requires terminal authorization and runner quiescence",async()=>{const f=fixture({terminal:true,unexpired:true});f.state.sealed=false;assert.equal(await f.run(),true);assert.equal(h.fence.mock.calls.length,0);const g=fixture({terminal:true,unexpired:true});h.runner.mockResolvedValue(false);assert.equal(await g.run(),true);assert.equal(h.fence.mock.calls.length,0);});
