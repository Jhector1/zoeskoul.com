import {describe,expect,it} from "vitest";
import {createHash} from "node:crypto";
import {applyProductionInitialMigration} from "./standaloneProductionInitialMigration";
import {deriveAppDatabaseNames,initialProductionRuntimeFenceBinding,observeProductionRuntimeFence,suspendProductionRuntime,type AdminConnect} from "@zoeskoul/db";
import {observeProductionMigrationPlan} from "./standaloneDevelopmentMigrationPlan";
import {reconcileProductionMigrationHistory,reopenProductionMigrationRuntime} from "./standaloneVerificationMigrationJournal";

const scope={ownerId:"owner",projectId:"project-1",sourceVersion:2};
const allocationId="c".repeat(32),names=deriveAppDatabaseNames(scope.projectId,"production",allocationId),database=names.database;
const binding={projectId:scope.projectId,allocationId};
const fenceBinding=initialProductionRuntimeFenceBinding(scope.projectId,allocationId);
const fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
const initial={name:"20260101_init",checksum:"a".repeat(64)},next={name:"20260102_add",checksum:"b".repeat(64)};
const applied=(...history:typeof initial[])=>history.map(row=>({...row,finished:true,rolledBack:false}));
function fixture(){
 let state={login:false,connect:false,marker:"zoebuild-runtime-fence-v1:"+fenceBinding as string|null};
 const control={sid:"123",active:"0",present:false,empty:true,history:[] as Record<string,unknown>[],granted:false,safe:true,foreign:false,allowed:true,protectedAccess:false,locked:true,failDdl:false,corruptHistory:false,extraSchema:false,revokeAfterDdl:false};
 const calls:string[]=[],databases:string[]=[];
 const connect:AdminConnect=async(db,work)=>{
  databases.push(db);expect(db).toBe(database);let before=structuredClone(state);let beforeGranted=control.granted;let beforeHistory=structuredClone(control.history),beforePresent=control.present,beforeEmpty=control.empty;let role=false;
  return work({query:async(sql,params)=>{
   calls.push(sql);
   if(sql.includes("pg_control_system"))return {rows:[{db,sid:control.sid,writable:true,direct:true,admin:true}]};
   if(sql.includes("AS unsafe"))return {rows:[{unsafe:control.foreign}]};
   if(sql.includes("AS marker")){expect(params).toEqual([names.runtimeRole]);return {rows:[{...state}]};}
   if(sql.includes("AS roles"))return {rows:[{roles:true,independent:true,database_owned:true,schema_owned:true,db_connect:true,db_restricted:true,schema_usage:true,schema_restricted:true}]};
   if(sql.includes("AS safe"))return {rows:[{safe:control.safe}]};
   if(sql.includes("AS locked"))return {rows:[{locked:control.locked}]};
   if(sql.includes("AS active"))return {rows:[{active:control.active}]};
   if(sql.includes("to_regclass"))return {rows:[{present:control.present}]};
   if(sql.includes("AS empty"))return {rows:[{empty:control.empty}]};
   if(sql.includes("AS supported"))return {rows:[{supported:!control.extraSchema}]};
   if(sql.includes("migration_name::text"))return {rows:control.corruptHistory?[]:control.history};
   if(sql.includes("FROM pg_class c"))return {rows:control.present?[{name:"_prisma_migrations",kind:"r",owned:true,required:false,excessive:false,any_access:control.protectedAccess},{name:"Product",kind:"r",owned:true,required:control.granted,excessive:false,any_access:control.granted}]:[]};
   if(sql.startsWith("BEGIN")){before=structuredClone(state);beforeGranted=control.granted;beforeHistory=structuredClone(control.history);beforePresent=control.present;beforeEmpty=control.empty;}
   if(sql==="ROLLBACK"){state=before;control.granted=beforeGranted;control.history=beforeHistory;control.present=beforePresent;control.empty=beforeEmpty;role=false;}
   if(sql.startsWith("SET LOCAL ROLE"))role=true;
   if(sql==="RESET ROLE")role=false;
   if(sql.startsWith("CREATE TABLE")){
    expect(role).toBe(true);
    if(sql.startsWith("CREATE TABLE public._prisma_migrations")){control.present=true;control.empty=false;}
    else if(control.failDdl)throw Error("synthetic DDL failure");
    else if(control.revokeAfterDdl)control.allowed=false;
   }
   if(sql.startsWith("INSERT INTO public._prisma_migrations")){expect(role).toBe(true);control.history.push({name:params?.[2],checksum:params?.[1],finished:true,rolledBack:false});}
   if(sql===`ALTER ROLE "${names.runtimeRole}" LOGIN`)state.login=true;
   if(sql===`ALTER ROLE "${names.runtimeRole}" NOLOGIN`)state.login=false;
   if(sql.startsWith("GRANT CONNECT"))state.connect=true;
   if(sql.startsWith("REVOKE CONNECT"))state.connect=false;
   if(sql.startsWith("COMMENT ON ROLE"))state.marker=sql.endsWith(" IS NULL")?null:sql.split("'")[1]!;
   if(sql.startsWith("GRANT SELECT"))control.granted=true;
   return {rows:[]};
  }});
 };
 const admin={connect,fence};const authorize=async()=>control.allowed;
 const input={scope,admin,database,allocationId,fenceBinding,authorize};
 return {control,calls,databases,input,read:()=>({...state}),open:()=>{state={login:true,connect:true,marker:null};},observe:()=>observeProductionRuntimeFence(connect,fence,binding),suspend:()=>suspendProductionRuntime(connect,fence,binding,fenceBinding,authorize)};
}
describe("Persistent production migration fence",()=>{
 it("observes only the separate production database and admits pristine initial planning without DDL",async()=>{
  const f=fixture();expect(await f.observe()).toEqual({state:"suspended",binding:fenceBinding});
  expect(await observeProductionMigrationPlan({...f.input,baseline:[],target:[initial]})).toMatchObject({kind:"initial",pending:[initial]});
  expect(f.databases.every(d=>d===database)).toBe(true);expect(database).not.toBe(deriveAppDatabaseNames(scope.projectId,"development",allocationId).database);
  expect(f.calls).toContain("BEGIN READ ONLY");expect(f.calls.some(s=>/^(ALTER|GRANT|CREATE|DROP|INSERT|UPDATE|DELETE) /.test(s))).toBe(false);
 });
 it("requires an exact fence, source, database, authorization and empty initial schema",async()=>{
  const f=fixture();const plan={...f.input,baseline:[],target:[initial]};
  await expect(observeProductionMigrationPlan({...plan,fenceBinding:"f".repeat(64)})).rejects.toThrow();
  await expect(observeProductionMigrationPlan({...plan,scope:{...scope,sourceVersion:0}})).rejects.toThrow();
  await expect(observeProductionMigrationPlan({...plan,database:deriveAppDatabaseNames(scope.projectId,"development",allocationId).database})).rejects.toThrow();
  f.control.allowed=false;await expect(observeProductionMigrationPlan(plan)).rejects.toThrow();f.control.allowed=true;
  f.control.empty=false;await expect(observeProductionMigrationPlan(plan)).rejects.toThrow();f.control.empty=true;
  f.open();await expect(observeProductionMigrationPlan(plan)).rejects.toThrow();
 });
 it("checks exact append-only history and rejects divergent applied checksums",async()=>{
  const f=fixture();f.control.present=true;f.control.history=applied(initial);
  const plan={...f.input,baseline:[initial],target:[initial,next]};
  expect(await observeProductionMigrationPlan(plan)).toMatchObject({kind:"append",pending:[next]});
  f.control.history=applied({...initial,checksum:next.checksum});await expect(observeProductionMigrationPlan(plan)).rejects.toThrow();
 });
 it("does not open an unmigrated allocation or a runtime missing privileges",async()=>{
  const f=fixture();const input={...f.input,history:[initial]};
  await expect(reopenProductionMigrationRuntime(input)).rejects.toThrow();
  f.control.present=true;f.control.history=applied(initial);
  await expect(reopenProductionMigrationRuntime(input)).rejects.toThrow();
  expect(f.read().login).toBe(false);expect(f.calls).not.toContain(`ALTER ROLE "${names.runtimeRole}" LOGIN`);
 });
 it("reconciles catalog ACLs while closed and reopens only after exact history and privileges",async()=>{
  const f=fixture();f.control.present=true;f.control.history=applied(initial);const input={...f.input,history:[initial]};
  await reconcileProductionMigrationHistory(input);expect(f.read().login).toBe(false);expect(f.control.granted).toBe(true);
  expect(f.calls).not.toContain(`ALTER ROLE "${names.runtimeRole}" LOGIN`);
  await reopenProductionMigrationRuntime(input);expect(await f.observe()).toEqual({state:"open",binding:null});
  const beforeOpen=f.calls.length;
  await reopenProductionMigrationRuntime(input);expect(await f.observe()).toEqual({state:"open",binding:null});
  expect(f.calls.slice(beforeOpen).some(s=>s.startsWith("ALTER ROLE")||s.startsWith("GRANT CONNECT"))).toBe(false);
  await expect(reopenProductionMigrationRuntime({...input,history:[{name:"20260101_init",checksum:"f".repeat(64)}]})).rejects.toThrow();
  await f.suspend();expect(await f.observe()).toEqual({state:"suspended",binding:fenceBinding});
 });
 it("refuses active sessions, protected migration metadata access, and foreign cluster/roles",async()=>{
  for(const reason of ["active","protectedAccess","sid","foreign","safe"] as const){
   const f=fixture();f.control.present=true;f.control.history=applied(initial);f.control.granted=true;
   if(reason==="active")f.control.active="1";else if(reason==="sid")f.control.sid="456";else if(reason==="safe")f.control.safe=false;else f.control[reason]=true;
   await expect(reopenProductionMigrationRuntime({...f.input,history:[initial]})).rejects.toThrow();expect(f.read().login).toBe(false);
  }
 });
});

const initialSql='CREATE TABLE "Product" ("id" TEXT NOT NULL, CONSTRAINT "Product_pkey" PRIMARY KEY ("id"));';
function initialInput(f:ReturnType<typeof fixture>){
 const migration={name:initial.name,checksum:createHash("sha256").update(initialSql).digest("hex")};
 return {...f.input,baseline:[],target:[migration],files:[{path:`prisma/migrations/${migration.name}/migration.sql`,content:initialSql}]};
}
describe("Production initial migration transaction",()=>{
 it("commits verified initial schema and Prisma history under the migration role, leaving runtime closed",async()=>{
  const f=fixture(),input=initialInput(f);
  expect(await applyProductionInitialMigration(input)).toEqual({history:input.target,runtime:"suspended"});
  expect(f.control.history).toEqual(applied(...input.target));
  const lock=f.calls.indexOf("SELECT pg_try_advisory_xact_lock(99173621,84002) AS locked"),ddl=f.calls.findIndex(s=>s.startsWith("CREATE TABLE public._prisma_migrations"));
  expect(lock).toBeLessThan(ddl);expect(f.calls.at(-1)).toBe("COMMIT");expect(f.read().login).toBe(false);
  await expect(applyProductionInitialMigration(input)).rejects.toThrow();
  expect(f.calls.filter(s=>s.startsWith("CREATE TABLE public._prisma_migrations"))).toHaveLength(1);
 });
 it("rolls back both schema and history if SQL fails or history does not verify",async()=>{
  for(const failure of ["failDdl","corruptHistory","revokeAfterDdl"] as const){
   const f=fixture();f.control[failure]=true;
   await expect(applyProductionInitialMigration(initialInput(f))).rejects.toThrow();
   expect(f.calls.at(-1)).toBe("ROLLBACK");expect(f.control.history).toEqual([]);expect(f.control.empty).toBe(true);expect(f.read().login).toBe(false);
  }
 });
 it("rejects changed files, nonempty baseline, wrong database and wrong allocation binding before SQL",async()=>{
  const f=fixture(),input=initialInput(f);
  for(const invalid of [{...input,files:[{...input.files[0]!,content:initialSql+" "}]},{...input,baseline:input.target},{...input,database:deriveAppDatabaseNames(scope.projectId,"development",allocationId).database},{...input,fenceBinding:"f".repeat(64)},{...input,files:[...input.files,...input.files]}]){
   await expect(applyProductionInitialMigration(invalid)).rejects.toThrow();
  }
  expect(f.calls).toEqual([]);
 });
 it("refuses busy, unauthorized, previously populated or unlocked production databases",async()=>{
  for(const failure of ["active","allowed","empty","locked","sid","open","extraSchema"] as const){
   const f=fixture();if(failure==="active")f.control.active="1";else if(failure==="sid")f.control.sid="456";else if(failure==="open")f.open();else if(failure==="extraSchema")f.control.extraSchema=true;else f.control[failure]=false;
   await expect(applyProductionInitialMigration(initialInput(f))).rejects.toThrow();expect(f.calls.some(s=>s.startsWith("CREATE TABLE"))).toBe(false);
  }
 });
 it("rejects unsupported SQL before database access even when checksum matches",async()=>{
  const f=fixture(),input=initialInput(f),content='DROP TABLE "Product";';
  await expect(applyProductionInitialMigration({...input,target:[{name:initial.name,checksum:createHash("sha256").update(content).digest("hex")}],files:[{...input.files[0]!,content}]})).rejects.toThrow();expect(f.calls).toEqual([]);
 });
});
