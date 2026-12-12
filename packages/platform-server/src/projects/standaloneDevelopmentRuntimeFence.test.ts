import {describe,expect,it} from "vitest";
import {deriveAppDatabaseNames,observeDevelopmentRuntimeFence,setDevelopmentRuntimeFence,type AdminConnect} from "@zoeskoul/db";
const scope={projectId:"test-project",allocationId:"a".repeat(32)},fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
const names=deriveAppDatabaseNames(scope.projectId,"development",scope.allocationId),binding="e".repeat(64);
const authorize=async()=>true;
function fixture(){
 let state={login:true,connect:true,marker:null as string|null},before=structuredClone(state);
 const control={active:"0",sid:"123",safe:true,foreign:false,locked:true};const calls:string[]=[];
 const connect:AdminConnect=async(db,run)=>{expect(db).toBe(names.database);return run({query:async(sql)=>{
  calls.push(sql);
  if(sql.includes("pg_control_system"))return {rows:[{db,sid:control.sid,writable:true,direct:true,admin:true}]};
  if(sql.includes("AS unsafe"))return {rows:[{unsafe:control.foreign}]};
  if(sql.includes("AS marker"))return {rows:[{...state}]};
  if(sql.includes("AS roles"))return {rows:[{roles:true,independent:true,database_owned:true,schema_owned:true,db_connect:true,db_restricted:true,schema_usage:true,schema_restricted:true}]};
  if(sql.includes("AS safe"))return {rows:[{safe:control.safe}]};
  if(sql.includes("AS locked"))return {rows:[{locked:control.locked}]};
  if(sql.includes("AS active"))return {rows:[{active:control.active}]};
  if(sql==="BEGIN")before=structuredClone(state);
  if(sql==="ROLLBACK")state=before;
  if(sql.endsWith(" NOLOGIN"))state.login=false;
  if(sql.endsWith(" LOGIN"))state.login=true;
  if(sql.startsWith("REVOKE CONNECT"))state.connect=false;
  if(sql.startsWith("GRANT CONNECT"))state.connect=true;
  if(sql.startsWith("COMMENT ON ROLE"))state.marker=sql.endsWith(" IS NULL")?null:sql.split("'")[1]!;
  return {rows:[]};
 }});};
 return {control,calls,read:()=>({...state}),manual:()=>{state.login=false;state.connect=false;},observe:()=>observeDevelopmentRuntimeFence(connect,fence,scope),set:(target:"open"|"suspended",token=binding,auth=authorize)=>setDevelopmentRuntimeFence(connect,fence,scope,target,token,auth)};
}
describe("database runtime writer fence",()=>{
 it("commits paired login and connect restrictions with exact durable marker",async()=>{const f=fixture();await f.set("suspended");expect(await f.observe()).toEqual({state:"suspended",binding});expect(f.read()).toEqual({login:false,connect:false,marker:"zoebuild-runtime-fence-v1:"+binding});expect(f.calls).toContain(`ALTER ROLE "${names.runtimeRole}" NOLOGIN`);expect(f.calls).toContain(`REVOKE CONNECT ON DATABASE "${names.database}" FROM "${names.runtimeRole}"`);});
 it("reopens only the matching fence, never another attempt",async()=>{const f=fixture();await f.set("suspended");await expect(f.set("open","f".repeat(64))).rejects.toThrow();expect((await f.observe()).state).toBe("suspended");await f.set("open");expect(await f.observe()).toEqual({state:"open",binding:null});});
 it("never takes ownership of a manually disabled unmarked role",async()=>{const f=fixture();f.manual();await expect(f.observe()).rejects.toThrow();await expect(f.set("open")).rejects.toThrow();expect(f.read().login).toBe(false);});
 it("denies unauthorized changes before opening an admin connection",async()=>{const f=fixture();await expect(f.set("suspended",binding,async()=>false)).rejects.toThrow();expect(f.calls).toEqual([]);});
 it("does not terminate an active runtime or migration session",async()=>{const f=fixture();f.control.active="1";await expect(f.set("suspended")).rejects.toThrow();expect(f.read().login).toBe(true);expect(f.calls.some(c=>c.includes("pg_terminate_backend"))).toBe(false);});
 it("fails closed on foreign cluster, foreign grants, unsafe role or lock contention",async()=>{for(const reason of ["sid","foreign","safe","locked"] as const){const f=fixture();if(reason==="sid")f.control.sid="456";else if(reason==="foreign")f.control.foreign=true;else f.control[reason]=false;await expect(f.set("suspended")).rejects.toThrow();expect(f.read().login).toBe(true);}});
 it("rolls back partial restriction on revoked authorization before commit",async()=>{const f=fixture();let count=0;await expect(f.set("suspended",binding,async()=>++count<3)).rejects.toThrow();expect(f.read().login).toBe(true);expect(f.calls).not.toContain("COMMIT");});
 it("keeps committed suspension on a lost post-commit authorization",async()=>{const f=fixture();let count=0;await expect(f.set("suspended",binding,async()=>++count<4)).rejects.toThrow();expect(f.read().login).toBe(false);expect((await f.observe()).state).toBe("suspended");});
});
