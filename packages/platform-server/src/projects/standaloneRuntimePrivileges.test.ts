import {describe,it,expect} from "vitest";
import {deriveAppDatabaseNames,reconcileIndependentRuntimePrivileges,assertIndependentRuntimePrivileges,type AdminConnect} from "@zoeskoul/db";
const scope={projectId:"project_test",environment:"verification" as const,allocationId:"a".repeat(32)};
const names=deriveAppDatabaseNames(scope.projectId,scope.environment,scope.allocationId);
const fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
function fixture(){
 const calls:string[]=[];let granted=new Set<string>();let badOwner=false,protectedAccess=false,busy=false,foreign=false,invalidScope=false,denyGrant=false;
 const objects=[{name:"_prisma_migrations",kind:"r"},{name:'Product"Quoted',kind:"r"},{name:"Product_id_seq",kind:"S"}];
 const connect:AdminConnect=async(db,run)=>{expect(db).toBe(names.database);return run({query:async(sql)=>{
 calls.push(sql);
 if(sql.includes("pg_control_system"))return {rows:[{db,sid:"123",admin:true,direct:true,writable:true}]};
 if(sql.includes("pg_try_advisory_xact_lock"))return {rows:[{locked:!busy}]};
 if(sql.includes("pg_stat_activity"))return {rows:[{active:busy?"1":"0"}]};
 if(sql.includes(" AS unsafe"))return {rows:[{unsafe:foreign}]};
 if(sql.includes(" AS roles"))return {rows:[{roles:!invalidScope,independent:true,database_owned:true,schema_owned:true,db_connect:true,db_restricted:true,schema_usage:true,schema_restricted:true}]};
 if(sql.includes("FROM pg_class c"))return {rows:objects.map(o=>({...o,owned:!badOwner,required:granted.has(o.name),excessive:false,any_access:granted.has(o.name)||protectedAccess&&o.name==="_prisma_migrations"}))};
 if(sql.startsWith("GRANT ")&&!denyGrant){for(const o of objects)if(sql.includes('public."'+o.name.replaceAll('"','""')+'"'))granted.add(o.name);}
 return {rows:[]};}})};
 const verify=async()=>{calls.push("VERIFY_HISTORY");};
 return {calls,connect,objects,granted,verify,run:(authorize=async()=>true,history=verify)=>reconcileIndependentRuntimePrivileges(connect,fence,scope,authorize,history),check:()=>assertIndependentRuntimePrivileges(connect,fence,scope),badOwner:()=>badOwner=true,protectedAccess:()=>protectedAccess=true,busy:()=>busy=true,foreign:()=>foreign=true,invalidScope:()=>invalidScope=true,denyGrant:()=>denyGrant=true};
}
describe("independent runtime ACL reconciliation",()=>{
 it("requires grants before runtime and grants only owned application tables and sequences after history",async()=>{const f=fixture();await expect(f.check()).rejects.toMatchObject({code:"APP_DATABASE_RUNTIME_PRIVILEGES_MISSING"});await f.run();expect(f.calls.filter(x=>x.startsWith("GRANT "))).toEqual([`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."Product""Quoted" TO "${names.runtimeRole}"`,`GRANT USAGE, SELECT ON SEQUENCE public."Product_id_seq" TO "${names.runtimeRole}"`]);expect(f.calls.indexOf("VERIFY_HISTORY")).toBeLessThan(f.calls.findIndex(x=>x.startsWith("GRANT ")));expect(f.calls.at(-1)).toBe("COMMIT");await f.check();expect(f.calls.at(-1)).toBe("ROLLBACK");});
 it("is idempotent and handles tables added by later verified migrations",async()=>{const f=fixture();await f.run();const count=f.calls.filter(x=>x.startsWith("GRANT ")).length;await f.run();expect(f.calls.filter(x=>x.startsWith("GRANT "))).toHaveLength(count);f.objects.push({name:"Later",kind:"r"});await expect(f.check()).rejects.toThrow();await f.run();await f.check();expect(f.calls.filter(x=>x.startsWith("GRANT "))).toHaveLength(count+1);});
 it("denies unauthorized or invalid history without grants",async()=>{const f=fixture();await expect(f.run(async()=>false)).rejects.toThrow();expect(f.calls).toEqual([]);await expect(f.run(async()=>true,async()=>{throw Error("history mismatch")})).rejects.toThrow();expect(f.calls.at(-1)).toBe("ROLLBACK");expect(f.calls.some(x=>x.startsWith("GRANT "))).toBe(false);});
 it("fails closed on foreign objects, role drift, foreign CONNECT, protected metadata or busy lease",async()=>{for(const key of ["badOwner","protectedAccess","busy","foreign","invalidScope"] as const){const f=fixture();f[key]();await expect(f.run()).rejects.toThrow();expect(f.calls.some(x=>x.startsWith("GRANT "))).toBe(false);expect(f.calls.at(-1)).toBe("ROLLBACK");}});
 it("does not commit unconfirmed grants or revoked authority",async()=>{const f=fixture();f.denyGrant();await expect(f.run()).rejects.toThrow();expect(f.calls).not.toContain("COMMIT");const g=fixture();let count=0;await expect(g.run(async()=>++count<3)).rejects.toThrow();expect(g.calls).not.toContain("COMMIT");expect(g.calls.at(-1)).toBe("ROLLBACK");});
});
