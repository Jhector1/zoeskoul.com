import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "vitest";
import {deriveAppDatabaseNames,type AdminConnect,type AdminSession} from "@zoeskoul/db";
import {compileOnlineProductionMigrations} from "./standaloneAdditiveMigrationPolicy";
import {applyProductionOnlineMigration} from "./standaloneProductionInitialMigration";
const scope={ownerId:"owner-one",projectId:"project-one",sourceVersion:2};
const allocationId="a".repeat(32),names=deriveAppDatabaseNames(scope.projectId,"production",allocationId);
const fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
const baseline=[{name:"init",checksum:"a".repeat(64)}];
const sql='CREATE TABLE "Supplier" ("id" SERIAL NOT NULL, CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")); CREATE UNIQUE INDEX "Supplier_id_key" ON "Supplier"("id");';
function plan(content=sql){const m={name:"next",checksum:createHash("sha256").update(content).digest("hex")};return {baseline,target:[...baseline,m],files:[{path:"prisma/migrations/next/migration.sql",content}]};}
function fixture(options:{active?:boolean;badHistory?:boolean;badAcl?:boolean;revoke?:boolean;ddlFailure?:boolean;grantFailure?:boolean;locked?:boolean;wrongCluster?:boolean;closed?:boolean}={}){
 let history=baseline.map(m=>({...m,finished:true,rolledBack:false}));if(options.badHistory)history[0]!.checksum="b".repeat(64);
 let added=false,granted=false,sequence=false,role=false,authorized=true;
 const queries:string[]=[];
 const session:AdminSession={async query(q,args){
  queries.push(q);
  if(q.includes("FROM pg_control_system()"))return {rows:[{db:names.database,sid:options.wrongCluster?"999":"123",writable:true,admin:true,direct:true}]};
  if(q.includes("pg_try_advisory_xact_lock"))return {rows:[{locked:options.locked!==false}]};
  if(q.includes("rolcanlogin AS login"))return {rows:[{login:!options.closed,connect:!options.closed,marker:options.closed?"zoebuild-runtime-fence-v1:"+"a".repeat(64):null}]};
  if(q.includes("AS unsafe"))return {rows:[{unsafe:false}]};
  if(q.includes("AS database_owned"))return {rows:[{roles:true,independent:true,database_owned:true,schema_owned:true,db_connect:true,db_restricted:true,schema_usage:true,schema_restricted:true}]};
  if(q.includes("AS safe"))return {rows:[{safe:true}]};
  if(q.includes("AS active")){assert.deepEqual(args,[options.closed?names.runtimeRole:names.migrationRole]);return {rows:[{active:options.active?"1":"0"}]};}
  if(q.includes("FROM pg_class c"))return {rows:[{name:"Product",kind:"r",owned:true,required:!options.badAcl,excessive:false,any_access:true},{name:"_prisma_migrations",kind:"r",owned:true,required:false,excessive:false,any_access:false},...(added?[{name:"Supplier",kind:"r",owned:true,required:granted,excessive:false,any_access:granted},{name:"Supplier_id_seq",kind:"S",owned:true,required:sequence,excessive:false,any_access:sequence}]:[])]};
  if(q.startsWith("SET LOCAL ROLE")){role=true;return {rows:[]};}
  if(q==="RESET ROLE"){role=false;return {rows:[]};}
  if(q.includes("migration_name::text")){assert.equal(role,true);return {rows:history};}
  if(q.startsWith("CREATE TABLE")){assert.equal(role,true);if(options.ddlFailure)throw Error("DDL failed");added=true;if(options.revoke)authorized=false;return {rows:[]};}
  if(q.startsWith("CREATE UNIQUE INDEX")){assert.equal(role,true);return {rows:[]};}
  if(q.startsWith("INSERT INTO public._prisma_migrations")){assert.equal(role,true);history.push({name:String(args?.[2]),checksum:String(args?.[1]),finished:true,rolledBack:false});return {rows:[]};}
  if(q.startsWith("GRANT SELECT")){assert.equal(role,false);assert.ok(q.includes('public."Supplier"'));if(options.grantFailure)throw Error("grant failed");granted=true;return {rows:[]};}
  if(q.startsWith("GRANT USAGE")){assert.equal(role,false);assert.ok(q.includes('public."Supplier_id_seq"'));sequence=true;return {rows:[]};}
  if(q==="ROLLBACK"){added=false;granted=false;sequence=false;history=history.slice(0,1);return {rows:[]};}
  if(/^(BEGIN|SET LOCAL |COMMIT)/.test(q))return {rows:[]};
  throw Error("Unexpected SQL: "+q);
 }};
 const connect:AdminConnect=async(database,run)=>{assert.equal(database,names.database);return run(session);};
 return {queries,run:()=>applyProductionOnlineMigration({scope,admin:{connect,fence},database:names.database,allocationId,authorize:async()=>authorized,...plan()}),state:()=>({history,added,granted,sequence})};
}
test("online planner accepts only new tables and their own indexes and constraints",()=>{
 const p=plan();assert.equal(compileOnlineProductionMigrations(p.files,p.baseline,p.target)[0]?.statements.length,2);
 const relations=plan('CREATE TABLE "Supplier" ("id" INTEGER NOT NULL, CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")); CREATE TABLE "Item" ("supplier" INTEGER); ALTER TABLE "Item" ADD CONSTRAINT "Item_fk" FOREIGN KEY ("supplier") REFERENCES "Supplier"("id");');assert.equal(compileOnlineProductionMigrations(relations.files,relations.baseline,relations.target)[0]?.statements.length,3);
 for(const bad of ['ALTER TABLE "Product" ADD COLUMN "note" TEXT;','CREATE INDEX "Product_idx" ON "Product"("id");','CREATE TABLE "Item" ("product" TEXT, CONSTRAINT "Item_fk" FOREIGN KEY ("product") REFERENCES "Product"("id"));','CREATE TABLE "__drizzle_hidden" ("id" TEXT);','DROP TABLE "Product";','CREATE TABLE "Item" ("id" TEXT); ALTER TABLE "Item" ADD CONSTRAINT "Item_fk" FOREIGN KEY ("id") REFERENCES "Product"("id");']){
  const p=plan(bad);assert.throws(()=>compileOnlineProductionMigrations(p.files,p.baseline,p.target),/APP_DATABASE_ADDITIVE_MIGRATION_UNSUPPORTED/);
 }
 assert.throws(()=>compileOnlineProductionMigrations(p.files,[{...baseline[0]!,checksum:"b".repeat(64)}],p.target));
});
test("online append commits exact history and new grants together while runtime stays open",async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{history:plan().target,runtime:"open"});assert.deepEqual(f.state().history.map(({name,checksum})=>({name,checksum})),plan().target);assert.equal(f.state().added,true);assert.equal(f.state().granted,true);assert.equal(f.state().sequence,true);assert.equal(f.queries.at(-1),"COMMIT");assert.ok(!f.queries.some(q=>/^(ALTER ROLE|REVOKE|GRANT CONNECT)|pg_terminate_backend/.test(q)));assert.ok(f.queries.findIndex(q=>q.startsWith("GRANT SELECT"))<f.queries.indexOf("COMMIT"));await assert.rejects(f.run());assert.equal(f.queries.filter(q=>q.startsWith("CREATE TABLE")).length,1);
});
test("bad baseline, active migrator, missing ACL, revocation, DDL and grant failures all deny commit",async()=>{
 for(const options of [{badHistory:true},{active:true},{badAcl:true},{revoke:true},{ddlFailure:true},{grantFailure:true},{locked:true,wrongCluster:true},{locked:false},{closed:true}]){const f=fixture(options);await assert.rejects(f.run());assert.ok(!f.queries.includes("COMMIT"));assert.equal(f.state().added,false);assert.equal(f.state().granted,false);assert.equal(f.state().history.length,1);}
});
