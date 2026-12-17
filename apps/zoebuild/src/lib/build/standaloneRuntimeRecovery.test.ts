import {describe,it,expect,vi} from "vitest";
import {deriveAppDatabaseNames,fenceIndependentVerificationDatabase,type AdminConnect,type PrismaClient} from "@zoeskoul/db";
import {generationReservationKey} from "./generationFundingIdentity";
import {reconcileExpiredSyntheticBrowserDebug} from "./standaloneSyntheticBrowserDebug";
import {approvedStandaloneMigrationAttempt,approvedStandaloneRuntimePlan,approvedStandaloneDevelopmentApplyAttempt,resolveStandaloneRecoveryGeneration,RECONCILED_EXPIRED_RUNTIME,RECONCILED_FENCED_RUNTIME,VERIFICATION_RECOVERY_FENCE,RECONCILED_SYNTHETIC_DEBUG,syntheticBrowserDebugAttemptId} from "./zoeStandaloneDraftAuthority";
import {CLOSED_RUNTIME_RELAY_FAILURE} from "./standaloneVerificationRuntimeJournal";
import {verificationMigrationBindingFingerprint,verificationRuntimeBindingFingerprint,RECONCILED_FENCED_MIGRATION,observeFencedVerificationMigrationHistory} from "./standaloneVerificationMigrationJournal";
import {parseStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
vi.mock("server-only",()=>({}));
vi.mock("./standaloneActiveRuntimePlan",()=>({readActiveStandaloneRuntimePlan:async()=>null}));
const probe=vi.hoisted(()=>({active:"0",sid:"123",admit:true,reads:0}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({
 configuredStandaloneDatabaseAdmin:()=>({fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async(database:string,run:(session:{query:(sql:string)=>Promise<{rows:unknown[]}>})=>Promise<unknown>)=>run({query:async(sql:string)=>{probe.reads++;return {rows:sql.includes("pg_stat_activity")?[{active:probe.active}]:[{db:database,sid:probe.sid,writable:true,direct:true,admin:true}]};}})}),
 verifyStandaloneDatabaseAdmission:async()=>{if(!probe.admit)throw Error("cluster denied");}
}));
const env={ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(48)};
const scope={ownerId:"owner",projectId:"project",sourceVersion:3,snapshotSha256:"a".repeat(64),operationId:"zb:edit:project:task"};
const bound={snapshotSha256:scope.snapshotSha256,plan:parseStandaloneDraftVerificationPlan({browserChecks:[{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"Item",keyColumn:"id",keyValue:"one",valueColumn:"quantity",value:"13"}]})};
const approval={...scope,requested:true,resume:true};
const attempt=(recoveryGeneration=0)=>approvedStandaloneMigrationAttempt({...approval,recoveryGeneration},env)!;
const provider="zoebuild-verification-runtime-v1";
function fixture(){
 const rows=new Map<string,Record<string,unknown>>(),resources=new Map<string,Record<string,unknown>>();
 const client={buildRun:{findUnique:async({where}:{where:{id:string}})=>rows.get(where.id)??null},buildResource:{findUnique:async({where}:{where:{id:string}})=>resources.get(where.id)??null}} as unknown as PrismaClient;
 function reconcile(generation=0){const id=attempt(generation),resourceId=`resource-${generation}`;
  rows.set(`runtime:${id}`,{buildProjectId:scope.projectId,sourceVersion:3,provider,operation:"test",status:"canceled",errorCode:RECONCILED_EXPIRED_RUNTIME,completedAt:new Date(2000),meta:{kind:provider,ownerId:scope.ownerId,operationId:scope.operationId,resourceId,snapshotSha256:scope.snapshotSha256,browserSha256:bound.plan.browserSha256,readbackSha256:bound.plan.readbackSha256,apiSha256:null,bindingFingerprint:"b".repeat(64),checkpointSha256:"c".repeat(64)}});
  resources.set(resourceId,{buildProjectId:scope.projectId,provider:"zoebuild-independent-postgres-v1",type:"database",status:"ready",config:{ownerId:scope.ownerId,environment:"verification",attemptId:id,sourceVersion:3,snapshotSha256:scope.snapshotSha256,expiresAtMs:1000}});
 }
 function succeed(generation=0,expired=true){
  reconcile(generation);const id=attempt(generation),resourceId=`resource-${generation}`,row=rows.get(`runtime:${id}`)!;
  const now=Date.now();Object.assign(row,{status:"succeeded",errorCode:null,startedAt:new Date(now-60000),completedAt:new Date(now-30000)});
  Object.assign(row.meta as object,{executionId:"01234567-89ab-4cde-8fab-0123456789ab",bindingFingerprint:verificationRuntimeBindingFingerprint("e".repeat(64),bound.plan,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET),readbackCount:bound.plan.readbackChecks.length,evidence:{artifactSha256:"d".repeat(64),browserSha256:bound.plan.browserSha256,browserSteps:bound.plan.browserChecks.length,apiSha256:null,apiSteps:0}});
  Object.assign(resources.get(resourceId)!.config as object,{expiresAtMs:now+(expired?-10000:60000)});
  rows.set(id,{status:"succeeded",errorCode:null,provider:"zoebuild-verification-migration-v1",operation:"migrate",buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,completedAt:new Date(now-70000),meta:{kind:"zoebuild-verification-migration-v1",ownerId:scope.ownerId,resourceId,snapshotSha256:scope.snapshotSha256,bindingFingerprint:"e".repeat(64)}});
 }
 return {client,rows,resources,reconcile,succeed,resolve:()=>resolveStandaloneRecoveryGeneration(client,scope,bound,env)};
}
describe("reconciled runtime successor",()=>{
 it("preserves original ID and does not skip running, failed or ordinary canceled attempts",async()=>{const f=fixture();expect(await f.resolve()).toBe(0);expect(attempt()).toBe(approvedStandaloneMigrationAttempt(approval,env));for(const status of ["running","failed","canceled"]){f.rows.set(`runtime:${attempt()}`,{status,errorCode:null});expect(await f.resolve()).toBe(0);}});
 it("selects the same fresh attempt independently without changing the development DDL identity",async()=>{const f=fixture();f.reconcile();const g=await f.resolve();expect(g).toBe(1);expect(await f.resolve()).toBe(1);expect(attempt(g)).not.toBe(attempt());expect(approvedStandaloneRuntimePlan({...approval,attemptId:attempt(g),recoveryGeneration:g},bound,env)).toEqual(bound.plan.browserChecks);expect(approvedStandaloneRuntimePlan({...approval,attemptId:attempt(),recoveryGeneration:g},bound,env)).toBeNull();expect(approvedStandaloneDevelopmentApplyAttempt({...approval,verificationAttemptId:attempt(g),recoveryGeneration:g},env)).toBe(approvedStandaloneDevelopmentApplyAttempt({...approval,verificationAttemptId:attempt()},env));});
 it("follows multiple reconciled attempts but stops on the current running attempt",async()=>{const f=fixture();f.reconcile();f.reconcile(1);f.rows.set(`runtime:${attempt(2)}`,{status:"running"});expect(await f.resolve()).toBe(2);});
 it("fails closed on wrong owner/task/plan/resource/expiry and fabricated evidence",async()=>{for(const key of ["ownerId","operationId","browserSha256","readbackSha256","resourceId","snapshotSha256","evidence"]){const f=fixture();f.reconcile();Object.assign(f.rows.get(`runtime:${attempt()}`)!.meta as object,{[key]:"wrong"});await expect(f.resolve()).rejects.toThrow("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");}const f=fixture();f.reconcile();Object.assign(f.resources.get("resource-0")!.config as object,{expiresAtMs:3000});await expect(f.resolve()).rejects.toThrow();});
 it("retains an unexpired successful attempt",async()=>{const f=fixture();f.succeed(0,false);expect(await f.resolve()).toBe(0);});
 it("advances past expired success after a reconciled predecessor, without changing the success or DDL identity",async()=>{const f=fixture();f.reconcile();f.succeed(1);const original=JSON.stringify([...f.rows,...f.resources]);expect(await f.resolve()).toBe(2);expect(await f.resolve()).toBe(2);expect(JSON.stringify([...f.rows,...f.resources])).toBe(original);expect(approvedStandaloneDevelopmentApplyAttempt({...approval,verificationAttemptId:attempt(2),recoveryGeneration:2},env)).toBe(approvedStandaloneDevelopmentApplyAttempt({...approval,verificationAttemptId:attempt()},env));});
 it("stops on a newly running attempt and never replays it",async()=>{const f=fixture();f.succeed();f.rows.set(`runtime:${attempt(1)}`,{status:"running"});expect(await f.resolve()).toBe(1);});
 it("rejects malformed success, mismatched evidence, missing migration, and wrong resource",async()=>{for(const mode of ["evidence","readback","task","expiry","migration","resource","completed","fingerprint"]){const f=fixture();f.succeed();const row=f.rows.get(`runtime:${attempt()}`)!;const m=row.meta as Record<string,unknown>;if(mode==="evidence")m.evidence={};if(mode==="readback")m.readbackCount=0;if(mode==="task")m.operationId="wrong";if(mode==="expiry")Object.assign(f.resources.get("resource-0")!.config as object,{expiresAtMs:1});if(mode==="migration")f.rows.delete(attempt());if(mode==="resource")Object.assign(f.resources.get("resource-0")!.config as object,{attemptId:attempt(1)});if(mode==="completed")row.completedAt=null;if(mode==="fingerprint")m.bindingFingerprint="f".repeat(64);await expect(f.resolve()).rejects.toThrow("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");}});
});

it("advances a strictly closed relay failure without expiration or success evidence",async()=>{const f=fixture();f.succeed(0,false);const row=f.rows.get(`runtime:${attempt()}`)!;const m=row.meta as Record<string,unknown>;Object.assign(row,{status:"canceled",errorCode:CLOSED_RUNTIME_RELAY_FAILURE});delete m.evidence;delete m.readbackCount;m.relayFailure={artifactSha256:"d".repeat(64),browserSha256:bound.plan.browserSha256,code:"BROWSER_RELAY_FAILURE"};expect(await f.resolve()).toBe(1);const original=JSON.stringify([...f.rows,...f.resources]);expect(await f.resolve()).toBe(1);expect(JSON.stringify([...f.rows,...f.resources])).toBe(original);m.relayFailure={...m.relayFailure as object,browserSha256:"f".repeat(64)};await expect(f.resolve()).rejects.toThrow();});
it("does not skip a purported relay close lacking the successful migration binding",async()=>{const f=fixture();f.succeed();const row=f.rows.get(`runtime:${attempt()}`)!;const m=row.meta as Record<string,unknown>;Object.assign(row,{status:"canceled",errorCode:CLOSED_RUNTIME_RELAY_FAILURE});delete m.evidence;delete m.readbackCount;m.relayFailure={artifactSha256:"d".repeat(64),browserSha256:bound.plan.browserSha256,code:"BROWSER_RELAY_FAILURE"};f.rows.delete(attempt());await expect(f.resolve()).rejects.toThrow();});

function syntheticReconciled(){
 const f=fixture();f.succeed();const parent=attempt(),child=syntheticBrowserDebugAttemptId(parent),row=f.rows.get(`runtime:${parent}`)!,m=row.meta as Record<string,unknown>;
 Object.assign(row,{status:"failed"});delete m.evidence;delete m.readbackCount;m.rejection={artifactSha256:"d".repeat(64),browserSha256:bound.plan.browserSha256,failedStep:0};
 const now=Date.now(),done=new Date(now),marker={parentAttemptId:parent,executionId:m.executionId,checkpointSha256:m.checkpointSha256,operationId:scope.operationId};
 f.rows.set(`debug:${child}`,{buildProjectId:scope.projectId,sourceVersion:3,provider:"zoebuild-synthetic-browser-debug-v1",operation:"test",status:"canceled",errorCode:RECONCILED_SYNTHETIC_DEBUG,completedAt:done,meta:{kind:"zoebuild-synthetic-browser-debug-v1",ownerId:scope.ownerId,snapshotSha256:scope.snapshotSha256,...marker,phase:"selecting",sequence:3,ordinal:3,requestSha256:"a".repeat(64)}});
 const {rejection:_,...runtimeMeta}=m;
 f.rows.set(`runtime:${child}`,{...row,status:"canceled",errorCode:RECONCILED_SYNTHETIC_DEBUG,startedAt:new Date(now-20000),completedAt:done,meta:{...runtimeMeta,resourceId:"child-resource"}});
 f.resources.set("child-resource",{...f.resources.get("resource-0"),config:{...f.resources.get("resource-0")!.config as object,attemptId:child,syntheticBrowserDebug:marker}});
 f.rows.set(child,{...f.rows.get(parent),meta:{...f.rows.get(parent)!.meta as object,resourceId:"child-resource"}});
 return {...f,child};
}
it("advances an expired rejected parent only after exact paired synthetic cancellation",async()=>{const f=syntheticReconciled();const original=JSON.stringify([...f.rows,...f.resources]);expect(await f.resolve()).toBe(1);expect(await f.resolve()).toBe(1);expect(JSON.stringify([...f.rows,...f.resources])).toBe(original);});
it("preserves an ordinary rejection and refuses incomplete or mismatched synthetic reconciliation",async()=>{for(const mode of ["running","missing","wrong-owner","wrong-task","unexpired","wrong-parent","command","migration"]){const f=syntheticReconciled();const d=f.rows.get(`debug:${f.child}`)!;if(mode==="running"){d.status="running";expect(await f.resolve()).toBe(0);continue;}if(mode==="missing")f.rows.delete(`runtime:${f.child}`);if(mode==="wrong-owner")Object.assign(d.meta as object,{ownerId:"wrong"});if(mode==="wrong-task")Object.assign(d.meta as object,{operationId:"wrong"});if(mode==="unexpired")Object.assign(f.resources.get("child-resource")!.config as object,{expiresAtMs:Date.now()+60000});if(mode==="wrong-parent")Object.assign(d.meta as object,{parentAttemptId:attempt(1)});if(mode==="command")Object.assign(d.meta as object,{commandSha256:"a".repeat(64)});if(mode==="migration")f.rows.delete(f.child);await expect(f.resolve()).rejects.toThrow();}});

const newExecution="11234567-89ab-4cde-8fab-0123456789ab";
function interruptedFixture(){
 const f=syntheticReconciled(),d=f.rows.get(`debug:${f.child}`)!,r=f.rows.get(`runtime:${f.child}`)!,parent=f.rows.get(`runtime:${attempt()}`)!;
 Object.assign(d,{status:"running",errorCode:null,completedAt:null});Object.assign(r,{status:"running",errorCode:null,completedAt:null});
 Object.assign(d.meta as object,{phase:"selected",operation:"click",commandSha256:"b".repeat(64)});
 for(const [id,row] of f.rows)row.id=id;
 for(const [id,allocationId] of [["resource-0","a".repeat(32)],["child-resource","b".repeat(32)]] as const){const row=f.resources.get(id)!;Object.assign(row,{providerRef:allocationId});Object.assign(row.config as object,{schemaVersion:1,clusterSystemId:"123",allocationId,database:deriveAppDatabaseNames(scope.projectId,"verification",allocationId).database});}
 const oldId=(d.meta as Record<string,unknown>).executionId as string,meta={kind:"zoe-agent-execution-v1",userId:scope.ownerId,operationId:scope.operationId,sourceVersion:scope.sourceVersion};
 f.rows.set(oldId,{id:oldId,buildProjectId:scope.projectId,operation:"ai_edit",status:"failed",completedAt:new Date(),meta});
 const current={id:newExecution,meta,errorCode:null};
 const cp={sourceVersion:scope.sourceVersion,phase:"working",nextStep:19,contentSha256:"c".repeat(64),commitOutcome:null};
 const holds:Array<{userId:string;status:string;idempotencyKey:string}>=[];
 const opts={held:0,failUpdate:0,updates:0,owner:true};
 probe.active="0";probe.sid="123";probe.admit=true;probe.reads=0;
 const tx={...f.client,$queryRaw:async()=>opts.owner?[{id:scope.projectId}]:[],buildProject:{findFirst:async()=>opts.owner?{id:scope.projectId}:null},zoeBuildAgentCheckpoint:{findUnique:async()=>cp},aiCreditReservation:{count:async({where}:{where:{userId:string;status:string;OR:Array<{idempotencyKey:{startsWith?:string;in?:string[]}}>}})=>opts.held+holds.filter(h=>h.userId===where.userId&&h.status===where.status&&where.OR.some(({idempotencyKey:k})=>k.startsWith!==undefined?h.idempotencyKey.startsWith(k.startsWith):k.in?.includes(h.idempotencyKey))).length},buildRun:{...f.client.buildRun,findMany:async()=>[current],updateMany:async({where,data}:{where:{id:string};data:Record<string,unknown>})=>{opts.updates++;if(opts.failUpdate===opts.updates)return {count:0};Object.assign(f.rows.get(where.id)!,data);return {count:1};}}};
 const client={...tx,$transaction:async(fn:(v:typeof tx)=>Promise<unknown>)=>{const before=structuredClone(f.rows);try{return await fn(tx);}catch(e){f.rows.clear();for(const [id,row] of before)f.rows.set(id,row);throw e;}}} as unknown as PrismaClient;
 return {...f,opts,cp,current,oldId,parent,holds,run:(deps:Parameters<typeof reconcileExpiredSyntheticBrowserDebug>[4]={confirmRunner:async()=>false})=>reconcileExpiredSyntheticBrowserDebug(client,{...scope,executionId:newExecution,checkpointSha256:"c".repeat(64)},bound,env,deps)};
}
it("reconciles the selected click atomically, preserves rejection, never claims the command succeeded, and is retry-stable",async()=>{const f=interruptedFixture(),original=JSON.stringify(f.parent);const result=await f.run();expect(result?.attemptId).toBe(attempt());expect(result?.failedStep).toBe(0);expect(result?.syntheticDebug).toBeUndefined();expect(f.opts.updates).toBe(2);expect(probe.reads).toBe(4);expect(await f.resolve()).toBe(1);expect(f.rows.get(`debug:${f.child}`)?.meta).toMatchObject({phase:"selected",operation:"click",commandSha256:"b".repeat(64),reconciledOutcome:"unknown"});expect(JSON.stringify(f.parent)).toBe(original);expect(await f.run()).toEqual(result);expect(f.opts.updates).toBe(2);});
it("does not advance a canceled selected command without an explicit unknown outcome",async()=>{const f=syntheticReconciled();Object.assign(f.rows.get(`debug:${f.child}`)!.meta as object,{phase:"selected",operation:"click",commandSha256:"b".repeat(64)});await expect(f.resolve()).rejects.toThrow();});
it("denies active sessions, unexpired allocation, credit holds, identity drift, stale checkpoint or active old execution",async()=>{for(const mode of ["sessions","expiry","credits","cluster","admission","owner","checkpoint","old","command"]){const f=interruptedFixture();if(mode==="sessions")probe.active="1";if(mode==="expiry")Object.assign(f.resources.get("child-resource")!.config as object,{expiresAtMs:Date.now()+100000});if(mode==="credits")f.opts.held=1;if(mode==="cluster")probe.sid="999";if(mode==="admission")probe.admit=false;if(mode==="owner")f.opts.owner=false;if(mode==="checkpoint")f.cp.contentSha256="f".repeat(64);if(mode==="old")f.rows.get(f.oldId)!.status="running";if(mode==="command")Object.assign(f.rows.get(`debug:${f.child}`)!.meta as object,{commandSha256:"bad"});await expect(f.run()).rejects.toThrow();expect(f.rows.get(`debug:${f.child}`)?.status).toBe("running");expect(f.opts.updates).toBe(0);}});
it("rolls back both journal updates if the second CAS or canonical migration proof fails",async()=>{for(const mode of ["cas","migration"]){const f=interruptedFixture();if(mode==="cas")f.opts.failUpdate=2;else f.rows.delete(f.child);await expect(f.run()).rejects.toThrow();expect(f.rows.get(`debug:${f.child}`)?.status).toBe("running");expect(f.rows.get(`runtime:${f.child}`)?.status).toBe("running");expect(await f.resolve()).toBe(0);}});

it("ignores unrelated historical free reservations without modifying them",async()=>{const f=interruptedFixture();f.holds.push({userId:scope.ownerId,status:"reserved",idempotencyKey:generationReservationKey(scope.ownerId,"zb:edit:other:old:edit:step:7","free_generation")},{userId:scope.ownerId,status:"reserved",idempotencyKey:generationReservationKey(scope.ownerId,"zb:edit:project:other:edit:step:19","free_generation")});const before=JSON.stringify(f.holds);expect((await f.run())?.attemptId).toBe(attempt());expect(JSON.stringify(f.holds)).toBe(before);});
it("denies exact unresolved free and paid task or debug holds",async()=>{for(const kind of ["next-free","base-free","debug-current-free","debug-prior-free","task-paid","debug-paid"]){const f=interruptedFixture(),debug=`zb:edit:${scope.projectId}:${f.child}`;const raw=kind==="next-free"?`${scope.operationId}:edit:step:19`:kind==="base-free"?`${scope.operationId}:edit`:kind==="debug-current-free"?`${debug}:edit:step:3`:kind==="debug-prior-free"?`${debug}:edit:step:0`:kind==="task-paid"?`${scope.operationId}:edit:step:19`:`${debug}:edit:step:3`;f.holds.push({userId:scope.ownerId,status:"reserved",idempotencyKey:generationReservationKey(scope.ownerId,raw,kind.endsWith("free")?"free_generation":undefined)});await expect(f.run()).rejects.toThrow();expect(f.opts.updates).toBe(0);}});
it("does not confuse another owner or a settled reservation with an active exact hold",async()=>{const f=interruptedFixture(),raw=`${scope.operationId}:edit:step:19`;f.holds.push({userId:"other",status:"reserved",idempotencyKey:raw},{userId:scope.ownerId,status:"settled",idempotencyKey:generationReservationKey(scope.ownerId,raw,"free_generation")});expect((await f.run())?.attemptId).toBe(attempt());});
it("fails closed on an invalid checkpoint ordinal",async()=>{for(const nextStep of [-1,1.5,2147483647]){const f=interruptedFixture();f.cp.nextStep=nextStep;await expect(f.run()).rejects.toThrow();expect(f.opts.updates).toBe(0);}});

// The ordinary runtime is abandoned after the edit finishes, not rejected by a
// browser assertion. Retain the complete migration and immutable runtime binding.
function ordinaryInterruptedFixture(){
 const f=interruptedFixture(),id=attempt(),row=f.rows.get(`runtime:${id}`)!,m=row.meta as Record<string,unknown>,resource=f.resources.get("resource-0")!,c=resource.config as Record<string,unknown>,migration=f.rows.get(id)!;
 f.rows.delete(`debug:${f.child}`);f.rows.delete(`runtime:${f.child}`);f.rows.delete(f.child);f.resources.delete("child-resource");
 delete m.rejection;
 Object.assign(row,{status:"running",errorCode:null,completedAt:null});
 const secretRef="zoebuild-secret:v1:runtime-fixture",migrationSecretRef="zoebuild-secret:v1:migration-fixture";
 Object.assign(resource,{secretRef});Object.assign(c,{migrationSecretRef});
 const fingerprint=verificationMigrationBindingFingerprint({...scope,attemptId:id},{id:"resource-0",providerRef:resource.providerRef as string,secretRef,migrationSecretRef,database:c.database as string,clusterSystemId:c.clusterSystemId as string,expiresAtMs:c.expiresAtMs as number},env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET);
 Object.assign(m,{bindingFingerprint:verificationRuntimeBindingFingerprint(fingerprint,bound.plan,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET)});
 Object.assign(migration.meta as object,{bindingFingerprint:fingerprint,history:[{name:"20261209000000_init",checksum:"e".repeat(64)}]});
 return {...f,row,m,resource,c,migration};
}
it("reconciles an expired ordinary runtime, preserves exact source and migration and selects a new attempt once",async()=>{
 const f=ordinaryInterruptedFixture(),meta=structuredClone(f.m),migration=structuredClone(f.migration),resource=structuredClone(f.resource),checkpoint=structuredClone(f.cp);
 expect(await f.run()).toBeNull();expect(f.row.status).toBe("canceled");expect(f.row.errorCode).toBe(RECONCILED_EXPIRED_RUNTIME);expect(f.row.meta).toEqual(meta);expect(f.migration).toEqual(migration);expect(f.resource).toEqual(resource);expect(f.cp).toEqual(checkpoint);expect(probe.reads).toBe(2);expect(f.opts.updates).toBe(1);expect(await f.resolve()).toBe(1);expect(await f.run()).toBeNull();expect(f.opts.updates).toBe(1);
});
it("fails closed for ordinary runtime expiry, active execution, role sessions, reservation and stale binding",async()=>{
 for(const mode of ["expiry","sessions","old","current","owner","checkpoint","credits","free","cluster","admission","resource","secret","migration","history","plan","evidence","synthetic","copy","cas"]){
  const f=ordinaryInterruptedFixture();
  if(mode==="expiry")f.c.expiresAtMs=Date.now()+60_000;
  if(mode==="sessions")probe.active="1";
  if(mode==="old")f.rows.get(f.oldId)!.status="running";
  if(mode==="current")f.current.id=f.oldId;
  if(mode==="owner")f.opts.owner=false;
  if(mode==="checkpoint")f.cp.contentSha256="f".repeat(64);
  if(mode==="credits")f.opts.held=1;
  if(mode==="free")f.holds.push({userId:scope.ownerId,status:"reserved",idempotencyKey:generationReservationKey(scope.ownerId,`${scope.operationId}:edit:step:19`,"free_generation")});
  if(mode==="cluster")probe.sid="999";
  if(mode==="admission")probe.admit=false;
  if(mode==="resource")f.c.database="wrong";
  if(mode==="secret")f.c.migrationSecretRef=f.resource.secretRef;
  if(mode==="migration")f.migration.status="failed";
  if(mode==="history")Object.assign(f.migration.meta as object,{history:[]});
  if(mode==="plan")f.m.browserSha256="f".repeat(64);
  if(mode==="evidence")f.m.evidence={};
  if(mode==="synthetic")f.c.syntheticBrowserDebug={};
  if(mode==="copy")f.c.existingDataVerification={};
  if(mode==="cas")f.opts.failUpdate=1;
  await expect(f.run()).rejects.toThrow();expect(f.rows.get(`runtime:${attempt()}`)?.status).toBe("running");expect(await f.resolve()).toBe(0);
 }
});
it("ordinary recovery preserves unrelated historical free reservations",async()=>{const f=ordinaryInterruptedFixture();f.holds.push({userId:scope.ownerId,status:"reserved",idempotencyKey:generationReservationKey(scope.ownerId,"zb:edit:other:old:edit:step:19","free_generation")});const before=structuredClone(f.holds);expect(await f.run()).toBeNull();expect(await f.resolve()).toBe(1);expect(f.holds).toEqual(before);});

function unexpiredOrdinaryFixture(){
 const f=ordinaryInterruptedFixture();f.c.expiresAtMs=Date.now()+60_000;
 const fingerprint=verificationMigrationBindingFingerprint({...scope,attemptId:attempt()},{id:"resource-0",providerRef:f.resource.providerRef as string,secretRef:f.resource.secretRef as string,migrationSecretRef:f.c.migrationSecretRef as string,database:f.c.database as string,clusterSystemId:f.c.clusterSystemId as string,expiresAtMs:f.c.expiresAtMs as number},env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET);
 Object.assign(f.migration.meta as object,{bindingFingerprint:fingerprint});f.m.bindingFingerprint=verificationRuntimeBindingFingerprint(fingerprint,bound.plan,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET);
 return f;
}
it("immediately fences an unexpired abandoned runtime after Runner quiescence, preserving allocation expiry and source",async()=>{
 const f=unexpiredOrdinaryFixture(),original=structuredClone(f.resource),checkpoint=structuredClone(f.cp);let confirmed=0,fenced=0;
 expect(await f.run({confirmRunner:async input=>{confirmed++;expect(input.attemptId).toBe(attempt());expect(input.snapshotSha256).toBe(scope.snapshotSha256);return true;},fenceDatabase:async(_connect,_fence,input)=>{fenced++;expect(confirmed).toBe(1);expect(input.projectId).toBe(scope.projectId);expect(input.allocationId).toBe(f.c.allocationId);}})).toBeNull();
 expect(fenced).toBe(1);expect(f.row.status).toBe("canceled");expect(f.row.errorCode).toBe(RECONCILED_FENCED_RUNTIME);expect((f.row.meta as Record<string,unknown>).recoveryFence).toBe(VERIFICATION_RECOVERY_FENCE);expect(f.resource).toEqual(original);expect(f.cp).toEqual(checkpoint);expect(await f.resolve()).toBe(1);
 expect(await f.run()).toBeNull();expect(f.opts.updates).toBe(1);
});
it("denies unconfirmed Runner or failed DB fence without terminal success or retry",async()=>{
 for(const mode of ["runner","database","sessions"]){const f=unexpiredOrdinaryFixture();let calls=0;if(mode==="sessions")probe.active="1";
  await expect(f.run({confirmRunner:async()=>mode!=="runner",fenceDatabase:async()=>{calls++;throw Error("private");}})).rejects.toThrow(mode==="runner"?"RUNNER_RECOVERY_UNCONFIRMED":"DATABASE_RECOVERY_FENCE_UNCONFIRMED");
  expect(calls).toBe(mode==="database"?1:0);expect(f.opts.updates).toBe(0);expect(await f.resolve()).toBe(0);
 }
});
it("denies altered fence evidence and missing original migration",async()=>{
 for(const mode of ["marker","migration","evidence","copy"]){const f=unexpiredOrdinaryFixture();await f.run({confirmRunner:async()=>true,fenceDatabase:async()=>{}});const row=f.rows.get(`runtime:${attempt()}`)!;
  if(mode==="marker")Object.assign(row.meta as object,{recoveryFence:"wrong"});if(mode==="migration")f.rows.delete(attempt());if(mode==="evidence")Object.assign(row.meta as object,{evidence:{}});if(mode==="copy")f.c.existingDataVerification={};
  await expect(f.resolve()).rejects.toThrow();
 }
});

function databaseFenceFixture(mode="ok"){
 const scope={projectId:"project",allocationId:"a".repeat(32)},names=deriveAppDatabaseNames(scope.projectId,"verification",scope.allocationId),fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
 let login=2,connectable=true,commits=0;const sql:string[]=[];
 const connect:AdminConnect=async(database,run)=>run({query:async(text:string,values?:unknown[])=>{
  sql.push(text);let rows:Record<string,unknown>[]=[];
  if(text.includes("pg_control_system"))rows=[{db:database,sid:mode==="cluster"?"456":"123",writable:true,direct:true,admin:true}];
  else if(text.includes("pg_try_advisory_lock"))rows=[{locked:true}];
  else if(text.includes("pg_advisory_unlock"))rows=[{unlocked:true}];
  else if(text.includes("AS unsafe"))rows=[{unsafe:mode==="foreign"}];
  else if(text.includes("AS owned")){expect(values).toEqual([names.database,names.migrationRole,names.runtimeRole]);rows=[{owned:mode!=="ownership"}];}
  else if(text.includes("pg_stat_activity"))rows=[{active:mode==="active"?"1":"0"}];
  else if(text.startsWith("ALTER ROLE")){expect([`ALTER ROLE "${names.migrationRole}" NOLOGIN`,`ALTER ROLE "${names.runtimeRole}" NOLOGIN`].includes(text)).toBe(true);login=Math.max(0,login-1);}
  else if(text.startsWith("REVOKE CONNECT")){expect(text).toBe(`REVOKE CONNECT ON DATABASE "${names.database}" FROM "${names.migrationRole}", "${names.runtimeRole}"`);connectable=false;}
  else if(text.includes("AS closed"))rows=[{closed:login===0&&!connectable&&mode!=="closed"}];
  else if(text==="COMMIT")commits++;
  else if(text==="ROLLBACK"){login=2;connectable=true;}
  return {rows};
 }});
 return {run:()=>fenceIndependentVerificationDatabase(connect,fence,scope),sql,commits:()=>commits};
}
it("uses only the independent verification roles, verifies closure and supports idempotent retry",async()=>{
 const f=databaseFenceFixture();await f.run();await f.run();expect(f.commits()).toBe(2);expect(f.sql.filter(s=>s.includes("AS closed")).length).toBe(4);expect(f.sql.some(s=>/DROP |pg_terminate_backend| LOGIN\b/.test(s))).toBe(false);
});
it("denies wrong cluster, foreign access, wrong ownership and active sessions before changing credentials",async()=>{
 for(const mode of ["cluster","foreign","ownership","active"]){const f=databaseFenceFixture(mode);await expect(f.run()).rejects.toThrow();expect(f.commits()).toBe(0);expect(f.sql.some(s=>s.startsWith("ALTER ROLE"))).toBe(false);}
});
it("rolls back when the verification role fence cannot be confirmed",async()=>{
 const f=databaseFenceFixture("closed");await expect(f.run()).rejects.toThrow("APP_DATABASE_VERIFICATION_FENCE_UNCONFIRMED");expect(f.commits()).toBe(0);expect(f.sql.includes("ROLLBACK")).toBe(true);
});

// Initial revision zero mirrors a live interrupted credential relay. No fake
// runtime row or migration-success receipt is needed to select a successor.
function interruptedMigrationFixture(sourceVersion=0,expired=true){
 const operation="01234567-89ab-4cde-8fab-0123456789ad",input={...scope,sourceVersion,operationId:`zb:edit:${scope.projectId}:${operation}`,executionId:newExecution,checkpointSha256:"c".repeat(64)};
 const id=approvedStandaloneMigrationAttempt({...input,requested:true,resume:true},env)!,allocationId="a".repeat(32),database=deriveAppDatabaseNames(input.projectId,"verification",allocationId).database;
 const oldId="01234567-89ab-4cde-8fab-0123456789ab",now=Date.now(),started=new Date(now-60_000),completed=new Date(now-59_000);
 const resource={id:"resource-0",buildProjectId:input.projectId,type:"database",provider:"zoebuild-independent-postgres-v1",status:"ready",providerRef:allocationId,secretRef:"zoebuild-secret:v1:runtime-fixture",config:{schemaVersion:1,ownerId:input.ownerId,environment:"verification",sourceVersion,attemptId:id,snapshotSha256:input.snapshotSha256,clusterSystemId:"123",allocationId,database,expiresAtMs:now+(expired?-1000:60_000),migrationSecretRef:"zoebuild-secret:v1:migration-fixture"}};
 const history=[{name:"init",checksum:"e".repeat(64)}],kind="zoebuild-verification-migration-v1";
 const fingerprint=verificationMigrationBindingFingerprint({...input,attemptId:id},{id:resource.id,providerRef:allocationId,secretRef:resource.secretRef,migrationSecretRef:resource.config.migrationSecretRef,database,clusterSystemId:"123",expiresAtMs:resource.config.expiresAtMs},env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET);
 const migration={id,buildProjectId:input.projectId,sourceVersion,operation:"migrate",provider:kind,status:"running",errorCode:null,startedAt:started,completedAt:null,meta:{kind,ownerId:input.ownerId,resourceId:resource.id,snapshotSha256:input.snapshotSha256,bindingFingerprint:fingerprint,history}};
 const executionMeta={kind:"zoe-agent-execution-v1",userId:input.ownerId,operationId:input.operationId,sourceVersion};
 const old={id:oldId,buildProjectId:input.projectId,operation:"ai_edit",status:"succeeded",startedAt:new Date(now-90_000),completedAt:completed,meta:executionMeta};
 const current={id:newExecution,errorCode:null,meta:executionMeta};
 const cp={sourceVersion,phase:"working",nextStep:20,contentSha256:input.checkpointSha256,commitOutcome:null};
 const rows=new Map<string,Record<string,unknown>>([[id,migration],[oldId,old]]);
 const opts={owner:true,held:0,oldCount:1,updates:0,failCAS:false,runner:true,fence:true,observe:true};
 const effects:string[]=[];
 probe.active="0";probe.sid="123";probe.admit=true;probe.reads=0;
 const tx={
  $queryRaw:async()=>opts.owner?[{id:input.projectId}]:[],
  buildProject:{findFirst:async()=>opts.owner?{id:input.projectId}:null},
  codeProject:{findFirst:async()=>opts.owner?{creationRequestKey:`zb:initial:v1:${operation}`} :null},
  zoeBuildAgentCheckpoint:{findUnique:async()=>cp},aiCreditReservation:{count:async()=>opts.held},
  buildResource:{findUnique:async({where}:{where:{id:string}})=>where.id===resource.id?resource:null},
  buildRun:{findUnique:async({where}:{where:{id:string}})=>rows.get(where.id)??null,
   findFirst:async()=>null,
   findMany:async({where}:{where:{status:unknown}})=>typeof where.status==="object"?Array.from({length:opts.oldCount},()=>old):[current],
   updateMany:async({where,data}:{where:{id:string;status:string;meta:{equals:unknown}};data:Record<string,unknown>})=>{
    opts.updates++;const row=rows.get(where.id);if(opts.failCAS||row?.status!==where.status||JSON.stringify(row.meta)!==JSON.stringify(where.meta.equals))return {count:0};Object.assign(row,data);return {count:1};}
  }
 };
 const client={...tx,$transaction:async(fn:(v:typeof tx)=>Promise<unknown>)=>{const saved=structuredClone(rows);try{return await fn(tx);}catch(error){rows.clear();for(const [k,v] of saved)rows.set(k,v);throw error;}}} as unknown as PrismaClient;
 const run=(historyState:"absent"|"matching"|"other"="absent")=>reconcileExpiredSyntheticBrowserDebug(client,input,bound,env,{
  confirmRunner:async candidate=>{effects.push("runner");expect(candidate.attemptId).toBe(id);return opts.runner;},
  fenceDatabase:async(_connect,_fence,fenced)=>{effects.push("fence");expect(fenced).toEqual({projectId:input.projectId,allocationId});if(!opts.fence)throw Error("fence failed");},
  observeMigrationHistory:async(_admin,observed)=>{effects.push("history");expect(observed.database).toBe(database);expect(observed.history).toEqual(history);if(!opts.observe)throw Error("observe failed");return historyState;}
 });
 return {input,id,old,cp,resource,migration,rows,opts,effects,client,run,resolve:()=>resolveStandaloneRecoveryGeneration(client,input,bound,env)};
}
it("fences a revision-zero migration and selects one fresh verification attempt without source, resource or history mutation",async()=>{
 const f=interruptedMigrationFixture(),resource=structuredClone(f.resource),checkpoint=structuredClone(f.cp),history=structuredClone(f.migration.meta.history);
 expect(await f.resolve()).toBe(0);expect(await f.run()).toBeNull();expect(f.effects).toEqual(["runner","fence","history"]);
 const row=f.rows.get(f.id)!;expect(row.status).toBe("canceled");expect(row.errorCode).toBe(RECONCILED_FENCED_MIGRATION);expect(row.meta).toMatchObject({history,recovery:{historyState:"absent",operationId:f.input.operationId,checkpointSha256:f.input.checkpointSha256}});
 expect(f.resource).toEqual(resource);expect(f.cp).toEqual(checkpoint);expect(f.rows.has(`runtime:${f.id}`)).toBe(false);expect(await f.resolve()).toBe(1);expect(await f.run()).toBeNull();expect(f.opts.updates).toBe(1);expect(f.effects).toEqual(["runner","fence","history"]);
 const next=approvedStandaloneMigrationAttempt({...f.input,requested:true,resume:true,recoveryGeneration:1},env);expect(next).not.toBe(f.id);
});
it("abandons completed or partial isolated history without claiming success or replaying old SQL",async()=>{
 for(const state of ["matching","other"] as const){const f=interruptedMigrationFixture(3);expect(await f.run(state)).toBeNull();expect(f.rows.get(f.id)?.meta).toMatchObject({recovery:{historyState:state}});expect(f.rows.get(f.id)?.status).toBe("canceled");expect(await f.resolve()).toBe(1);}
});
it("denies missing or ambiguous execution, active sessions, failed fences, copied data and mismatched resource identity",async()=>{
 for(const mode of ["old-missing","old-ambiguous","old-active","owner","checkpoint","credits","cluster","admission","sessions","runner","fence","observe","copy","synthetic","fingerprint","history","wrong-allocation","CAS"]){
  const f=interruptedMigrationFixture(3);
  if(mode==="old-missing")f.opts.oldCount=0;if(mode==="old-ambiguous")f.opts.oldCount=2;if(mode==="old-active")f.old.status="running";if(mode==="owner")f.opts.owner=false;if(mode==="checkpoint")f.cp.contentSha256="f".repeat(64);if(mode==="credits")f.opts.held=1;if(mode==="cluster")probe.sid="999";if(mode==="admission")probe.admit=false;if(mode==="sessions")probe.active="1";if(mode==="runner")f.opts.runner=false;if(mode==="fence")f.opts.fence=false;if(mode==="observe")f.opts.observe=false;if(mode==="copy")Object.assign(f.resource.config,{existingDataVerification:{}});if(mode==="synthetic")Object.assign(f.resource.config,{syntheticBrowserDebug:{}});if(mode==="fingerprint")f.migration.meta.bindingFingerprint="f".repeat(64);if(mode==="history")f.migration.meta.history=[];if(mode==="wrong-allocation")f.resource.config.database="wrong";if(mode==="CAS")f.opts.failCAS=true;
  await expect(f.run()).rejects.toThrow();expect(f.rows.get(f.id)?.status).toBe("running");expect(await f.resolve()).toBe(0);
 }
});
it("rejects a tampered terminal recovery proof instead of advancing the attempt",async()=>{
 for(const mode of ["proof","task","history","allocation","completion"]){const f=interruptedMigrationFixture();await f.run();const row=f.rows.get(f.id)!,meta=row.meta as Record<string,unknown>,recovery=meta.recovery as Record<string,unknown>;
 if(mode==="proof")recovery.proof="f".repeat(64);if(mode==="task")recovery.operationId="wrong";if(mode==="history")meta.history=[{name:"other",checksum:"e".repeat(64)}];if(mode==="allocation")f.resource.config.allocationId="f".repeat(32);if(mode==="completion")row.completedAt=new Date(0);
 await expect(f.resolve()).rejects.toThrow();}
});
it("retries reconciliation idempotently after the role fence commits but the journal CAS fails",async()=>{const f=interruptedMigrationFixture();f.opts.failCAS=true;await expect(f.run()).rejects.toThrow();expect(await f.resolve()).toBe(0);f.opts.failCAS=false;await f.run();expect(f.effects).toEqual(["runner","fence","history","runner","fence","history"]);expect(await f.resolve()).toBe(1);});
it("observes only the exact fenced cluster and Prisma history without claiming that an absent ledger means no SQL",async()=>{
 const projectId="project",allocationId="a".repeat(32),database=deriveAppDatabaseNames(projectId,"verification",allocationId).database,history=[{name:"init",checksum:"e".repeat(64)}];
 for(const mode of ["absent","matching","other","open","active","cluster"]){
  const queries:string[]=[];
  const admin={fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async<T>(_database:string,work:Parameters<AdminConnect>[1]):Promise<T>=>work({query:async sql=>{queries.push(sql);return {rows:sql.includes("pg_control_system")?[{db:database,sid:mode==="cluster"?"999":"123",writable:true,direct:true,admin:true}]:sql.includes("pg_roles WHERE rolname IN")?[{closed:mode!=="open"}]:sql.includes("pg_stat_activity")?[{active:mode==="active"?"1":"0"}]:sql.includes("to_regclass")?[{present:mode!=="absent"}]:sql.includes("migration_name")?[{...history[0],finished:mode==="matching",rolledBack:false}]:[]};}}) as Promise<T>};
  const observe=()=>observeFencedVerificationMigrationHistory(admin,{projectId,allocationId,database,history});
  if(["open","active","cluster"].includes(mode))await expect(observe()).rejects.toThrow();else{expect(await observe()).toBe(mode);expect(queries.at(-1)).toBe("ROLLBACK");}
  expect(queries.some(sql=>/^(ALTER|CREATE|DROP|INSERT|UPDATE|DELETE|GRANT|REVOKE) /i.test(sql))).toBe(false);
 }
});

it("fences an unexpired interrupted migration before selecting a successor",async()=>{const f=interruptedMigrationFixture(0,false),expiry=f.resource.config.expiresAtMs;await f.run();expect(f.effects).toEqual(["runner","fence","history"]);expect(f.resource.config.expiresAtMs).toBe(expiry);expect(await f.resolve()).toBe(1);});
