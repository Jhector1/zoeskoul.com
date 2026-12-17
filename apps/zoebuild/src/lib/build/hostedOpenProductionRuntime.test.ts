import assert from "node:assert/strict";
import {test} from "vitest";
import {deriveAppDatabaseNames,verifyOpenProductionRuntime,type AdminConnect,type AdminSession} from "@zoeskoul/db";
const scope={projectId:"project-fixture",allocationId:"a".repeat(32)};
const names=deriveAppDatabaseNames(scope.projectId,"production",scope.allocationId);
const fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
function fixture(options:{required?:boolean;locked?:boolean;history?:boolean;authorized?:boolean;wrongCluster?:boolean}={}){
 const queries:string[]=[];
 const session:AdminSession={async query(sql){
  queries.push(sql);
  if(sql.includes("FROM pg_control_system()"))return {rows:[{db:names.database,sid:options.wrongCluster?"999":"123",writable:true,admin:true,direct:true}]};
  if(sql.includes("pg_try_advisory_xact_lock"))return {rows:[{locked:options.locked!==false}]};
  if(sql.includes("rolcanlogin AS login"))return {rows:[{login:true,connect:true,marker:null}]};
  if(sql.includes("AS unsafe"))return {rows:[{unsafe:false}]};
  if(sql.includes("AS database_owned"))return {rows:[{roles:true,independent:true,database_owned:true,schema_owned:true,db_connect:true,db_restricted:true,schema_usage:true,schema_restricted:true}]};
  if(sql.includes("AS safe"))return {rows:[{safe:true}]};
  if(sql.includes("FROM pg_class c"))return {rows:[{name:"Product",kind:"r",owned:true,required:options.required!==false,excessive:false,any_access:true},{name:"_prisma_migrations",kind:"r",owned:true,required:false,excessive:false,any_access:false}]};
  if(/^(BEGIN READ ONLY|SET LOCAL |RESET ROLE|COMMIT|ROLLBACK)/.test(sql))return {rows:[]};
  throw Error("Unexpected SQL: "+sql);
 }};
 const connect:AdminConnect=async (database,run)=>{assert.equal(database,names.database);return run(session);};
 let historyChecks=0;
 const run=()=>verifyOpenProductionRuntime(connect,fence,scope,async()=>options.authorized!==false,async s=>{assert.equal(s,session);historyChecks++;if(options.history===false)throw Error("history changed");});
 return {run,queries,historyChecks:()=>historyChecks};
}
test("open production verification checks history and ACLs without DDL or draining existing connections",async()=>{
 const f=fixture();await f.run();assert.equal(f.historyChecks(),1);assert.ok(f.queries.includes("BEGIN READ ONLY"));assert.equal(f.queries.at(-1),"COMMIT");assert.ok(!f.queries.some(q=>/^(ALTER|GRANT|REVOKE|CREATE|DROP|TRUNCATE)|pg_terminate_backend|pg_stat_activity/.test(q)));
});
test("open production verification rejects busy, unsafe and changed history before allowing the candidate",async()=>{
 for(const options of [{required:false},{locked:false},{history:false},{authorized:false},{wrongCluster:true}]){
  const f=fixture(options);await assert.rejects(f.run());assert.ok(!f.queries.includes("COMMIT"));if(f.queries.includes("BEGIN READ ONLY"))assert.equal(f.queries.at(-1),"ROLLBACK");
 }
});
