import {it} from "vitest";
import assert from "node:assert/strict";
import {createAppDatabasePlan,deriveAppDatabaseNames,retireIndependentVerificationDatabase,type PrismaClient,type AdminConnect} from "@zoeskoul/db";
import {createStandaloneDatabaseJournal,createStandaloneDatabaseCredentialResolver,ensureVerificationDatabase,retireVerificationAllocation,readOwnedStandaloneDatabaseUsage,type VerificationDatabaseScope} from "./standaloneDatabaseCoordinator";
const dev={ownerId:"owner_a",projectId:"project_a",sourceVersion:2};
const scope:VerificationDatabaseScope={...dev,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
const fence={platformSystemId:"111",applicationSystemId:"222",maintenanceDatabase:"postgres"};
const key=Buffer.alloc(32,23);
type Row={id:string;buildProjectId:string;status:string;type:string;provider:string;providerRef:string;secretRef:string;config:Record<string,unknown>};
type Secret={id:string;buildProjectId:string;ciphertext:Uint8Array};
type Where={id?:string;buildProjectId?:string;status?:string;providerRef?:string;config?:{path:string[];equals:unknown};AND?:Where[]};
function fixture(){
 let state:{resources:Row[];secrets:Secret[]}={resources:[],secrets:[]};let verGuard=true,owner=true,revision=true;
 const events:string[]=[];let remoteFail=false,dropFail=false,retiredPresent=false;
 function matches(row:Row,w:Where):boolean{return (!w.id||row.id===w.id)&&(!w.buildProjectId||row.buildProjectId===w.buildProjectId)&&(!w.status||row.status===w.status)&&(!w.providerRef||row.providerRef===w.providerRef)&&(!w.config||row.config[w.config.path[0]!]===w.config.equals)&&(!w.AND||w.AND.every(x=>matches(row,x)));}
 function tx(draft:typeof state){return {
  $queryRaw:async(parts:TemplateStringsArray,...values:unknown[])=>parts.join("").includes("_prisma_migrations")?[{ok:!values.includes("20261205010000_zoebuild_verification_database_journal")||verGuard}]:owner&&(revision||!parts.join("").includes('"currentVersion"'))?[{id:dev.projectId}]:[],
  buildSecret:{create:async({data}:{data:Secret})=>{draft.secrets.push(data);return {id:data.id}},findFirst:async({where}:{where:{id:string;buildProjectId:string}})=>draft.secrets.find(r=>r.id===where.id&&r.buildProjectId===where.buildProjectId)??null},
  buildResource:{findMany:async({where}:{where:Where})=>draft.resources.filter(r=>matches(r,where)),findFirst:async({where}:{where:Where})=>draft.resources.find(r=>matches(r,where))??null,create:async({data}:{data:Omit<Row,"id">})=>{const row={...data,id:`resource_${draft.resources.length+1}`};draft.resources.push(row);return row},updateMany:async({where,data}:{where:Where;data:{status:string}})=>{const rows=draft.resources.filter(r=>matches(r,where));rows.forEach(r=>r.status=data.status);return {count:rows.length}}}
 };}
 const client={$transaction:async<T>(run:(t:ReturnType<typeof tx>)=>Promise<T>)=>{const draft=structuredClone(state);const result=await run(tx(draft));state=draft;events.push("commit");return result},$queryRaw:async()=>[{ok:true}],buildResource:{findMany:async()=>structuredClone(state.resources)}} as unknown as PrismaClient;
 const connect:AdminConnect=async(database,run)=>{events.push("connect");if(remoteFail)throw Error("private endpoint");return run({query:async(sql,values)=>{
  events.push(sql.split(/\s+/).slice(0,2).join(" "));
  if(sql.includes("pg_control_system"))return {rows:[{db:database,sid:"222",writable:true,admin:true,direct:true}]};
  if(sql.includes("pg_try_advisory_lock"))return {rows:[{locked:true}]};
  if(sql.includes("pg_advisory_unlock"))return {rows:[{unlocked:true}]};
  if(sql.includes(" AS occupied"))return {rows:[{occupied:false}]};
  if(sql.includes(" AS unsafe"))return {rows:[{unsafe:false}]};
  if(sql.includes(" AS owned"))return {rows:[{owned:true}]};
  if(sql.includes(" AS absent"))return {rows:[{absent:true}]};
  if(sql.includes(" AS present"))return {rows:[{present:retiredPresent}]};
  if(sql.includes("pg_database_size"))return {rows:(values?.[0] as string[]).map(name=>({name,bytes:"1000"}))};
  if(sql.startsWith("DROP DATABASE")){assert.equal(state.resources.find(r=>r.config.environment==="verification")?.status,"deleting");if(dropFail)throw Error("busy");}
  return {rows:[]};
 }});};
 const journal=createStandaloneDatabaseJournal(client,key),resolver=createStandaloneDatabaseCredentialResolver(client,key),admin={fence,connect};
 async function ready(s=scope){const plan=createAppDatabasePlan(s.projectId,"verification");const started=await journal.begin(s,plan,fence);await journal.finish(s,started.entry,fence);return {plan,resourceId:started.entry.resourceId};}
 const provision=(s=scope)=>ensureVerificationDatabase({scope:s,journal,connect,fence,authorize:async()=>true});
 const retire=(resourceId:string,s=scope)=>retireVerificationAllocation({client,scope:s,resourceId,admin,authorize:async()=>true});
 return {client,journal,resolver,admin,connect,ready,provision,retire,state:()=>state,events,denyGuard:()=>{verGuard=false},denyOwner:()=>{owner=false},advance:()=>{revision=false},failRemote:()=>{remoteFail=true},failDrop:()=>{dropFail=true},setRetiredPresent:()=>{retiredPresent=true}};
}
it("separates development and verification allocations and encrypted roles",async()=>{
 const f=fixture(),d=createAppDatabasePlan(dev.projectId,"development");const begin=await f.journal.begin(dev,d,fence);await f.journal.finish(dev,begin.entry,fence);const v=await f.ready();assert.notEqual(v.plan.database,d.database);assert.equal(f.state().resources.length,2);assert.equal(f.state().secrets.length,4);assert(!JSON.stringify(f.state()).includes(v.plan.migrationPassword));
 const input={scope,fence,resourceId:v.resourceId,authorize:async()=>true};await f.resolver.withMigrationCredential(input,async c=>{assert.equal(c.username,v.plan.migrationRole);assert.equal(c.password,v.plan.migrationPassword)});await f.resolver.withRuntimeCredential(input,async c=>{assert.equal(c.username,v.plan.runtimeRole);assert.equal(c.password,v.plan.runtimePassword)});
 await assert.rejects(f.resolver.withRuntimeCredential({...input,scope:dev},async()=>{throw Error("never")}),{code:"APP_DATABASE_BINDING_UNAVAILABLE"});
});
it("requires new journal migration and valid attempt before provisioning",async()=>{const f=fixture();f.denyGuard();await assert.rejects(f.provision(),{code:"APP_DATABASE_VERIFICATION_JOURNAL_REQUIRED"});assert(!f.events.includes("connect"));assert.equal(f.state().resources.length,0);await assert.rejects(f.provision({...scope,attemptId:"invalid"}),{code:"APP_DATABASE_SCOPE_INVALID"});});
it("commits before DDL and never reruns a used verification attempt",async()=>{const f=fixture();await f.provision();assert.equal(f.events[0],"commit");assert(f.events.includes("connect"));const count=f.events.filter(x=>x==="connect").length;await assert.rejects(f.provision(),{code:"APP_DATABASE_RECONCILIATION_REQUIRED"});assert.equal(f.events.filter(x=>x==="connect").length,count);});
it("allows distinct attempts but refuses same attempt with altered candidate",async()=>{const f=fixture();const first=await f.ready();const second=await f.ready({...scope,attemptId:"12345678-1234-4234-8234-123456789abd"});assert.notEqual(first.resourceId,second.resourceId);await assert.rejects(f.provision({...scope,snapshotSha256:"b".repeat(64)}),{code:"APP_DATABASE_VERIFICATION_SCOPE_STALE"});});
it("denies stale digest, revision and expired credential handoffs",async()=>{const f=fixture(),v=await f.ready();let invoked=false;const input={scope,fence,resourceId:v.resourceId,authorize:async()=>true};const use=async()=>{invoked=true};const staleScope:VerificationDatabaseScope={...scope,snapshotSha256:"b".repeat(64)};await assert.rejects(f.resolver.withRuntimeCredential({...input,scope:staleScope},use),{code:"APP_DATABASE_VERIFICATION_SCOPE_STALE"});f.state().resources[0]!.config.expiresAtMs=1;await assert.rejects(f.resolver.withMigrationCredential(input,use),{code:"APP_DATABASE_VERIFICATION_SCOPE_STALE"});assert.equal(invoked,false);});
it("keeps ambiguous provisioning durable and refuses automatic retry",async()=>{const f=fixture();f.failRemote();await assert.rejects(f.provision(),{code:"APP_DATABASE_RECONCILIATION_REQUIRED"});assert.equal(f.state().resources[0]!.status,"provisioning");const n=f.events.length;await assert.rejects(f.provision(),{code:"APP_DATABASE_RECONCILIATION_REQUIRED"});assert(!f.events.slice(n).includes("connect"));});
it("retires only the matching verification database after revision advances",async()=>{const f=fixture(),v=await f.ready();f.advance();assert.deepEqual(await f.retire(v.resourceId),{state:"deleted",resourceId:v.resourceId});assert.equal(f.state().resources[0]!.status,"deleted");assert(f.events.includes("DROP DATABASE"));assert(f.events.includes("DROP ROLE"));await assert.rejects(f.retire(v.resourceId),{code:"APP_DATABASE_RECONCILIATION_REQUIRED"});});
it("denies foreign owner and mismatched candidate cleanup before remote calls",async()=>{const f=fixture(),v=await f.ready();await assert.rejects(f.retire(v.resourceId,{...scope,snapshotSha256:"b".repeat(64)}),{code:"APP_DATABASE_VERIFICATION_SCOPE_STALE"});f.denyOwner();await assert.rejects(f.retire(v.resourceId),{code:"APP_DATABASE_SCOPE_STALE"});assert(!f.events.includes("connect"));});
it("leaves failed disposal deleting and refuses destructive retry and credentials",async()=>{const f=fixture(),v=await f.ready();f.failDrop();await assert.rejects(f.retire(v.resourceId),{code:"APP_DATABASE_RECONCILIATION_REQUIRED"});assert.equal(f.state().resources[0]!.status,"deleting");await assert.rejects(f.resolver.withRuntimeCredential({scope,fence,resourceId:v.resourceId,authorize:async()=>true},async()=>{throw Error("never")}),{code:"APP_DATABASE_RECONCILIATION_REQUIRED"});const n=f.events.length;await assert.rejects(f.retire(v.resourceId),{code:"APP_DATABASE_RECONCILIATION_REQUIRED"});assert(!f.events.slice(n).includes("connect"));});
it("measures verification bytes and proves retired database absent",async()=>{const f=fixture(),v=await f.ready();assert.deepEqual(await readOwnedStandaloneDatabaseUsage(f.client,dev.ownerId,()=>f.admin),{state:"measured",bytes:"1000",databaseCount:1});await f.retire(v.resourceId);assert.deepEqual(await readOwnedStandaloneDatabaseUsage(f.client,dev.ownerId,()=>f.admin),{state:"none",bytes:"0",databaseCount:0});f.setRetiredPresent();assert.equal((await readOwnedStandaloneDatabaseUsage(f.client,dev.ownerId,()=>f.admin)).state,"unavailable");});
it("disposal derives verification-only names and checks cluster fence before DDL",async()=>{const calls:string[]=[];const connect:AdminConnect=async(_db,run)=>run({query:async sql=>{calls.push(sql);return {rows:[{db:"postgres",sid:"111",writable:true,admin:true,direct:true}]}}});const allocationId="a".repeat(32);assert.notEqual(deriveAppDatabaseNames(dev.projectId,"verification",allocationId).database,deriveAppDatabaseNames(dev.projectId,"development",allocationId).database);await assert.rejects(retireIndependentVerificationDatabase(connect,fence,{projectId:dev.projectId,allocationId}));assert.equal(calls.length,1);assert(!calls.some(x=>x.startsWith("DROP")));});
