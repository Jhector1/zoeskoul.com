import { describe, expect, it } from "vitest";
import { createAppDatabasePlan, type PrismaClient } from "@zoeskoul/db";
import { createStandaloneDatabaseJournal, createStandaloneDatabaseCredentialResolver, readOwnedProductionDatabaseBinding } from "./standaloneDatabaseCoordinator";
import { createBuildSecretStore } from "../security/buildSecretStore";
const scope={ownerId:"owner_a",projectId:"project_a",sourceVersion:1};
const fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
function fixture(){
  type Secret={id:string;buildProjectId:string;algorithm:string;keyVersion:number;iv:Uint8Array;authTag:Uint8Array;ciphertext:Uint8Array};
  type Resource={id:string;status:string;config:Record<string,unknown>;secretRef:string;providerRef:string;buildProjectId:string};
  let state:{secrets:Secret[];resources:Resource[]}={secrets:[],resources:[]};
  let guard=true,productionGuard=true,owner=true,saved=true,failCreate=false,committed=true,current=true;const queries:string[]=[];
  function txFor(draft:typeof state){return {
    $queryRaw:async (parts:TemplateStringsArray,...args:unknown[])=>{const sql=parts.join("");queries.push(sql);return sql.includes("_prisma_migrations")?[{ok:guard && (args[0]!=="20261211223000_zoebuild_production_database_journal"||productionGuard)}]:sql.includes("CodeProjectRevision")?[{ok:saved}]:sql.includes("BuildHostedActivation")?owner&&committed?[{id:scope.projectId}]:[]:owner&&(!sql.includes("currentVersion")||current)?[{id:scope.projectId}]:[];},
    buildSecret:{create:async ({data}:{data:Secret})=>{draft.secrets.push(data);return {id:data.id};},findFirst:async ({where}:{where:{id:string;buildProjectId:string}})=>draft.secrets.find(x=>x.id===where.id&&x.buildProjectId===where.buildProjectId)??null},
    buildResource:{findMany:async ({where}:{where:{config:{equals:string}}})=>draft.resources.filter(r=>r.config.environment===where.config.equals),findFirst:async ({where}:{where:{config:{equals:string};id:string}})=>draft.resources.find(r=>r.config.environment===where.config.equals&&r.id===where.id)??null,create:async ({data}:{data:Omit<Resource,"id">})=>{if(failCreate)throw Error("fixture failure");const r={...data,id:draft.resources.length?`resource_${draft.resources.length+1}`:"resource_a"};draft.resources.push(r);return r;},updateMany:async({where}:{where:{id:string}})=>{draft.resources.find(r=>r.id===where.id)!.status="ready";return {count:1};}},
  };}
  const client={$transaction:async <T>(run:(tx:ReturnType<typeof txFor>)=>Promise<T>)=>{const draft=structuredClone(state);const result=await run(txFor(draft));state=draft;return result;}} as unknown as PrismaClient;
  const masterKey=Buffer.alloc(32,7);
  const journal=createStandaloneDatabaseJournal(client,masterKey);
  const vault=()=>createBuildSecretStore({prisma:txFor(state) as unknown as PrismaClient,masterKey});
  return {client,journal,vault,resolver:createStandaloneDatabaseCredentialResolver(client,masterKey),state:()=>state,denyGuard:()=>{guard=false;},denyProductionGuard:()=>{productionGuard=false;},denySaved:()=>{saved=false;},denyOwner:()=>{owner=false;},failCreate:()=>{failCreate=true;},advanceEditor:()=>{current=false;},denyCommitted:()=>{committed=false;},queries};
}
describe("standalone database durable journal",()=>{
  it("uses existing encrypted vault, separate credentials, and safe metadata",async()=>{
    const f=fixture();const plan=createAppDatabasePlan(scope.projectId,"development");const started=await f.journal.begin(scope,plan,fence);
    expect(started.created).toBe(true);expect(started.entry.state).toBe("provisioning");expect(f.state().secrets).toHaveLength(2);
    const resource=f.state().resources[0]!;const serialized=JSON.stringify(f.state());expect(serialized).not.toContain(plan.runtimePassword);expect(serialized).not.toContain(plan.migrationPassword);
    const runtime=await f.vault().read({buildProjectId:scope.projectId,secretRef:resource.secretRef});const migration=await f.vault().read({buildProjectId:scope.projectId,secretRef:String(resource.config.migrationSecretRef)});
    expect(runtime).toMatchObject({purpose:"runtime",password:plan.runtimePassword});expect(migration).toMatchObject({purpose:"migration",password:plan.migrationPassword});
    await expect(f.vault().read({buildProjectId:"other_project",secretRef:resource.secretRef})).rejects.toMatchObject({code:"BUILD_SECRET_NOT_FOUND"});
    await f.journal.finish(scope,started.entry,fence);const again=await f.journal.begin(scope,createAppDatabasePlan(scope.projectId,"development"),fence);expect(again.created).toBe(false);expect(again.entry.state).toBe("ready");expect(f.state().secrets).toHaveLength(2);
  });
  it("rolls back encrypted secrets if the resource write fails",async()=>{const f=fixture();f.failCreate();await expect(f.journal.begin(scope,createAppDatabasePlan(scope.projectId,"development"),fence)).rejects.toThrow();expect(f.state()).toEqual({secrets:[],resources:[]});});
  it("requires the migration and actual platform identity before journaling",async()=>{const f=fixture();f.denyGuard();await expect(f.journal.begin(scope,createAppDatabasePlan(scope.projectId,"development"),fence)).rejects.toMatchObject({code:"APP_DATABASE_JOURNAL_GUARD_REQUIRED"});expect(f.state().secrets).toHaveLength(0);});
  it("rechecks owner and saved source before completion",async()=>{const f=fixture();const a=await f.journal.begin(scope,createAppDatabasePlan(scope.projectId,"development"),fence);f.denyOwner();await expect(f.journal.finish(scope,a.entry,fence)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});expect(f.state().resources[0]?.status).toBe("provisioning");});
});

describe("standalone development database credential handoff",()=>{
  async function ready(){const f=fixture();const plan=createAppDatabasePlan(scope.projectId,"development");const a=await f.journal.begin(scope,plan,fence);await f.journal.finish(scope,a.entry,fence);return {...f,plan,input:{scope,fence,resourceId:a.entry.resourceId,authorize:async()=>true}};}
  it("resolves exactly the restricted runtime role",async()=>{const f=await ready();const result=await f.resolver.withRuntimeCredential(f.input,async value=>{expect(value).toEqual({resourceId:f.input.resourceId,allocationId:f.plan.allocationId,clusterSystemId:fence.applicationSystemId,database:f.plan.database,username:f.plan.runtimeRole,password:f.plan.runtimePassword,purpose:"runtime"});expect(JSON.stringify(value)).not.toContain(f.plan.migrationPassword);return "consumed";});expect(result).toBe("consumed");expect(f.state().secrets).toHaveLength(2);});
  it("resolves the distinct migration role only on its own path",async()=>{const f=await ready();await f.resolver.withMigrationCredential(f.input,async value=>{expect(value.username).toBe(f.plan.migrationRole);expect(value.password).toBe(f.plan.migrationPassword);expect(value.purpose).toBe("migration");expect(JSON.stringify(value)).not.toContain(f.plan.runtimePassword);});});
  it("denies provisioning allocations",async()=>{const f=await ready();f.state().resources[0]!.status="provisioning";let calls=0;await expect(f.resolver.withRuntimeCredential(f.input,async()=>{calls++;})).rejects.toMatchObject({code:"APP_DATABASE_RECONCILIATION_REQUIRED"});expect(calls).toBe(0);});
  it("rejects incorrect resource and invalid cluster before consumer",async()=>{const f=await ready();let calls=0;const run=async()=>{calls++;};await expect(f.resolver.withRuntimeCredential({...f.input,resourceId:"foreign_resource"},run)).rejects.toMatchObject({code:"APP_DATABASE_BINDING_UNAVAILABLE"});await expect(f.resolver.withRuntimeCredential({...f.input,fence:{...fence,applicationSystemId:fence.platformSystemId}},run)).rejects.toMatchObject({code:"APP_DATABASE_CLUSTER_FENCE_REQUIRED"});expect(calls).toBe(0);});
  it("rejects wrong database name and swapped vault role",async()=>{const f=await ready();let calls=0;const run=async()=>{calls++;};const r=f.state().resources[0]!;r.config.database="untrusted";await expect(f.resolver.withRuntimeCredential(f.input,run)).rejects.toMatchObject({code:"APP_DATABASE_BINDING_INVALID"});const restored=f.state().resources[0]!;restored.config.database=f.plan.database;[restored.secretRef,restored.config.migrationSecretRef]=[String(restored.config.migrationSecretRef),restored.secretRef];await expect(f.resolver.withRuntimeCredential(f.input,run)).rejects.toMatchObject({code:"APP_DATABASE_BINDING_INVALID"});expect(calls).toBe(0);});
  it("denies admission initially and after asynchronous revocation",async()=>{const f=await ready();let admissions=0,calls=0;const run=async()=>{calls++;};await expect(f.resolver.withRuntimeCredential({...f.input,authorize:async()=>false},run)).rejects.toMatchObject({code:"APP_DATABASE_ADMISSION_DENIED"});await expect(f.resolver.withMigrationCredential({...f.input,authorize:async(_scope,purpose)=>purpose==="runtime"},run)).rejects.toMatchObject({code:"APP_DATABASE_ADMISSION_DENIED"});await expect(f.resolver.withRuntimeCredential({...f.input,authorize:async()=>++admissions===1},run)).rejects.toMatchObject({code:"APP_DATABASE_ADMISSION_DENIED"});expect(admissions).toBe(2);expect(calls).toBe(0);});
  it("rechecks saved scope after admission and rejects stale ownership",async()=>{const f=await ready();let admissions=0,calls=0;await expect(f.resolver.withRuntimeCredential({...f.input,authorize:async()=>{if(++admissions===2)f.denyOwner();return true;}},async()=>{calls++;})).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});expect(calls).toBe(0);});
  it("redacts consumer exceptions and never returns a credential on failure",async()=>{const f=await ready();await expect(f.resolver.withMigrationCredential(f.input,async value=>{throw Error(value.password);})).rejects.toMatchObject({message:"APP_DATABASE_EXECUTOR_UNAVAILABLE",code:"APP_DATABASE_EXECUTOR_UNAVAILABLE"});});
});

describe("production allocation journal",()=>{
  const production={...scope,environment:"production" as const};
  it("preserves independent development and production allocations and encrypted roles",async()=>{
    const f=fixture();const dev=createAppDatabasePlan(scope.projectId,"development");const a=await f.journal.begin(scope,dev,fence);await f.journal.finish(scope,a.entry,fence);
    const plan=createAppDatabasePlan(scope.projectId,"production");const b=await f.journal.begin(production,plan,fence);await f.journal.finish(production,b.entry,fence);
    expect(f.state().resources).toHaveLength(2);expect(f.state().secrets).toHaveLength(4);expect(plan.database).not.toBe(dev.database);
    const again=await f.journal.begin({...production,sourceVersion:2},createAppDatabasePlan(scope.projectId,"production"),fence);
    expect(again).toEqual({created:false,entry:{...b.entry,state:"ready"}});expect(f.state().secrets).toHaveLength(4);
    expect(JSON.stringify(f.state())).not.toContain(plan.runtimePassword);
  });
  it("denies missing production migration, missing saved revision and wrong plan environment",async()=>{
    const f=fixture();const plan=createAppDatabasePlan(scope.projectId,"production");f.denyProductionGuard();await expect(f.journal.begin(production,plan,fence)).rejects.toMatchObject({code:"APP_DATABASE_PRODUCTION_JOURNAL_REQUIRED"});
    const g=fixture();g.denySaved();await expect(g.journal.begin(production,plan,fence)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});
    await expect(g.journal.begin(scope,plan,fence)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_INVALID"});expect(g.state().secrets).toHaveLength(0);
  });
  it("keeps hosted credential release closed even for a ready allocation",async()=>{
    const f=fixture();const a=await f.journal.begin(production,createAppDatabasePlan(scope.projectId,"production"),fence);await f.journal.finish(production,a.entry,fence);
    let calls=0;const input={scope:production,fence,resourceId:a.entry.resourceId,authorize:async()=>{calls++;return true;}};
    await expect(f.resolver.withRuntimeCredential(input,async()=>{calls++;})).rejects.toMatchObject({code:"APP_DATABASE_HOSTED_CREDENTIALS_NOT_READY"});
    await expect(f.resolver.withMigrationCredential(input,async()=>{calls++;})).rejects.toMatchObject({code:"APP_DATABASE_HOSTED_CREDENTIALS_NOT_READY"});expect(calls).toBe(0);
  });
});

it("reads only the ready production journal binding without credentials",async()=>{
 const f=fixture(),production={...scope,environment:"production" as const},plan=createAppDatabasePlan(scope.projectId,"production");
 const a=await f.journal.begin(production,plan,fence);
 await expect(readOwnedProductionDatabaseBinding(f.client,production,fence,a.entry.resourceId)).rejects.toMatchObject({code:"APP_DATABASE_RECONCILIATION_REQUIRED"});
 await f.journal.finish(production,a.entry,fence);
 expect(await readOwnedProductionDatabaseBinding(f.client,production,fence,a.entry.resourceId)).toEqual({resourceId:a.entry.resourceId,allocationId:plan.allocationId,database:plan.database,clusterSystemId:fence.applicationSystemId});
 await expect(readOwnedProductionDatabaseBinding(f.client,production,fence,"foreign-resource")).rejects.toMatchObject({code:"APP_DATABASE_BINDING_UNAVAILABLE"});
 f.denySaved();await expect(readOwnedProductionDatabaseBinding(f.client,production,fence,a.entry.resourceId)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});
});


describe("dedicated production runtime vault handoff",()=>{
 async function ready(){const f=fixture(),production={...scope,environment:"production" as const},plan=createAppDatabasePlan(scope.projectId,"production");const a=await f.journal.begin(production,plan,fence);await f.journal.finish(production,a.entry,fence);return {...f,plan,input:{scope:production,fence,resourceId:a.entry.resourceId,allocationId:plan.allocationId,authorize:async()=>true}};}
 it("hands off only the exact production runtime credential",async()=>{const f=await ready();let count=0;await f.resolver.withProductionRuntimeCredential(f.input,async c=>{count++;expect(c.username).toBe(f.plan.runtimeRole);expect(c.password).toBe(f.plan.runtimePassword);expect(c.purpose).toBe("runtime");expect(JSON.stringify(c)).not.toContain(f.plan.migrationPassword);});expect(count).toBe(1);});
 it("rejects a mismatched allocation and denied authority before handoff",async()=>{const f=await ready();let count=0;const consume=async()=>{count++;};await expect(f.resolver.withProductionRuntimeCredential({...f.input,allocationId:"0".repeat(32)},consume)).rejects.toMatchObject({code:"APP_DATABASE_BINDING_UNAVAILABLE"});await expect(f.resolver.withProductionRuntimeCredential({...f.input,authorize:async()=>false},consume)).rejects.toMatchObject({code:"APP_DATABASE_ADMISSION_DENIED"});expect(count).toBe(0);});
 it("rechecks authority after the final journal read",async()=>{const f=await ready();let checks=0,count=0;await expect(f.resolver.withProductionRuntimeCredential({...f.input,authorize:async()=>++checks<3},async()=>{count++;})).rejects.toMatchObject({code:"APP_DATABASE_ADMISSION_DENIED"});expect(checks).toBe(3);expect(count).toBe(0);});
 it("redacts a failed production consumer",async()=>{const f=await ready();await expect(f.resolver.withProductionRuntimeCredential(f.input,async c=>{throw Error(c.password);})).rejects.toMatchObject({code:"APP_DATABASE_EXECUTOR_UNAVAILABLE",message:"APP_DATABASE_EXECUTOR_UNAVAILABLE"});});
});


describe("committed production browser credential handoff",()=>{
 async function ready(){const f=fixture(),production={...scope,environment:"production" as const},plan=createAppDatabasePlan(scope.projectId,"production");const a=await f.journal.begin(production,plan,fence);await f.journal.finish(production,a.entry,fence);return {...f,plan,input:{scope:production,fence,resourceId:a.entry.resourceId,allocationId:plan.allocationId,authorize:async()=>true,selection:{operationId:"operation-a",deploymentId:"deployment-a",generation:"2",activationToken:"2026-12-16T00:00:00.000000+00:00"}}};}
 it("allows an older committed revision without weakening ordinary production deployment admission",async()=>{
  const f=await ready();f.advanceEditor();
  await expect(f.resolver.withProductionRuntimeCredential(f.input,async()=>true)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});
  expect(await f.resolver.withCommittedProductionBrowserCredential(f.input,async c=>{expect(c.username).toBe(f.plan.runtimeRole);expect(c.password).toBe(f.plan.runtimePassword);return true;})).toBe(true);
  const reads=f.queries.filter(q=>q.includes("BuildHostedActivation"));expect(reads).toHaveLength(2);for(const sql of reads){expect(sql).not.toContain("currentVersion");expect(sql).toContain("pending.\"supersededBy\" IS NULL");expect(sql).toContain("FOR UPDATE OF b,c,a");}
 });
 it("denies a noncommitted or deleted saved revision, stale allocation and revoked grant",async()=>{
  const consume=async()=>{throw Error("UNEXPECTED_CONSUMER");};
  const f=await ready();f.denyCommitted();await expect(f.resolver.withCommittedProductionBrowserCredential(f.input,consume)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});
  const g=await ready();g.denySaved();await expect(g.resolver.withCommittedProductionBrowserCredential(g.input,consume)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});
  const k=await ready();await expect(k.resolver.withCommittedProductionBrowserCredential({...k.input,allocationId:"0".repeat(32)},consume)).rejects.toMatchObject({code:"APP_DATABASE_BINDING_UNAVAILABLE"});
  let checks=0;await expect(k.resolver.withCommittedProductionBrowserCredential({...k.input,authorize:async()=>++checks<3},consume)).rejects.toMatchObject({code:"APP_DATABASE_ADMISSION_DENIED"});
 });
 it("rechecks the selection after credential resolution",async()=>{
  const f=await ready();let checks=0;await expect(f.resolver.withCommittedProductionBrowserCredential({...f.input,authorize:async()=>{if(++checks===2)f.denyCommitted();return true;}},async()=>true)).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});
 });
});
