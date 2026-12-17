import {describe,it,expect,vi} from "vitest";
import {deriveAppDatabaseNames,type PrismaClient,type AdminConnect} from "@zoeskoul/db";
import {configuredStandaloneDatabaseAdmin,observeOwnedDevelopmentDatabase,readOwnedStandaloneDatabaseUsage,verifyStandaloneDatabaseAdmission,provisionScopedDevelopmentDatabase} from "./standaloneDatabaseCoordinator";
const ownerId="owner_a",projectId="project_a",allocationId="a".repeat(32);
const fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
const scope={ownerId,projectId,sourceVersion:1};
const database=deriveAppDatabaseNames(projectId,"development",allocationId).database;
const row={id:"resource_a",buildProjectId:projectId,providerRef:allocationId,type:"database",status:"ready",config:{schemaVersion:1,environment:"development",ownerId,clusterSystemId:"123",allocationId,database}};
function fixture(){
 const list=vi.fn(async(_args:unknown)=>[structuredClone(row)]),query=vi.fn(async()=>[{ok:true}]);
 const client={buildResource:{findMany:list},$queryRaw:query} as unknown as PrismaClient;
 const remote=vi.fn(async(sql:string,_params?:unknown[])=>sql.includes("pg_control_system")?{rows:[{db:"postgres",sid:"123",writable:true,admin:true,direct:true}]}:sql.includes("pg_database_size")?{rows:[{name:database,bytes:"9007199254740993"}]}:{rows:[{unsafe:false}]});
 const connect:AdminConnect=async(_db,run)=>run({query:remote});
 return {client,list,query,remote,admin:{fence,connect}};
}
describe("standalone database live control-plane composition",()=>{
 it("fails closed on absent configuration or same cluster",()=>{expect(()=>configuredStandaloneDatabaseAdmin({})).toThrow("APP_DATABASE_CONFIGURATION_REQUIRED");expect(()=>configuredStandaloneDatabaseAdmin({ZOEBUILD_APP_DB_SYSTEM_ID:"123",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123"})).toThrow();});
 it("checks platform identity before touching application PostgreSQL",async()=>{const f=fixture();f.query.mockResolvedValueOnce([{ok:false}]);await expect(verifyStandaloneDatabaseAdmission(f.client,f.admin)).rejects.toMatchObject({code:"APP_DATABASE_JOURNAL_GUARD_REQUIRED"});expect(f.remote).not.toHaveBeenCalled();});
 it("checks TLS admin cluster and public CONNECT readiness",async()=>{const f=fixture();await verifyStandaloneDatabaseAdmission(f.client,f.admin);expect(f.remote).toHaveBeenCalledTimes(2);});
 it("refuses operator provisioning outside explicit local scope before any DB IO",async()=>{const f=fixture();await expect(provisionScopedDevelopmentDatabase({client:f.client,scope,env:{NODE_ENV:"production"}})).rejects.toMatchObject({code:"APP_DATABASE_OPERATOR_SCOPE_REQUIRED"});expect(f.query).not.toHaveBeenCalled();});
 it("reports zero only when there are no independent allocation rows",async()=>{const f=fixture();f.list.mockResolvedValueOnce([]);const load=vi.fn(()=>f.admin);expect(await readOwnedStandaloneDatabaseUsage(f.client,ownerId,load)).toEqual({state:"none",bytes:"0",databaseCount:0});expect(load).not.toHaveBeenCalled();});
 it("measures exact bytes and does not return database names, even for archived projects",async()=>{const f=fixture();const result=await readOwnedStandaloneDatabaseUsage(f.client,ownerId,()=>f.admin);expect(result).toEqual({state:"measured",bytes:"9007199254740993",databaseCount:1});expect(f.list).toHaveBeenCalledTimes(2);expect(f.list.mock.calls[0]?.[0]).toMatchObject({where:{provider:"zoebuild-independent-postgres-v1",buildProject:{codeProject:{ownerId}}}});expect(f.remote.mock.calls[1]?.[1]).toEqual([[database]]);expect(JSON.stringify(result)).not.toContain(database);});
 it("rejects foreign ownership or forged database metadata before remote IO",async()=>{for(const config of [{...row.config,ownerId:"other"},{...row.config,database:"postgres"},{...row.config,clusterSystemId:"456"}]){const f=fixture();f.list.mockResolvedValueOnce([{...row,config}]);expect(await readOwnedStandaloneDatabaseUsage(f.client,ownerId,()=>f.admin)).toEqual({state:"unavailable",bytes:null,databaseCount:null});expect(f.remote).not.toHaveBeenCalled();}});
 it("does not report missing or provisioning DB as zero",async()=>{const f=fixture();f.list.mockResolvedValueOnce([{...row,status:"provisioning"}]);expect((await readOwnedStandaloneDatabaseUsage(f.client,ownerId,()=>f.admin)).state).toBe("unavailable");expect(f.remote).not.toHaveBeenCalled();});
 it("rejects changed ownership journal after measurement",async()=>{const f=fixture();f.list.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);expect((await readOwnedStandaloneDatabaseUsage(f.client,ownerId,()=>f.admin)).state).toBe("unavailable");});
 it("keeps failed cluster reads unknown and rejects extra results",async()=>{const f=fixture();f.remote.mockRejectedValueOnce(Error("private credential"));expect(await readOwnedStandaloneDatabaseUsage(f.client,ownerId,()=>f.admin)).toEqual({state:"unavailable",bytes:null,databaseCount:null});});
 it("observes allocation only for the exact owner and revision",async()=>{const findFirst=vi.fn(async(_input:unknown)=>({resources:[{type:"database",status:"ready"}]}));const client={buildProject:{findFirst}} as unknown as PrismaClient;expect(await observeOwnedDevelopmentDatabase(client,scope)).toBe("allocated");expect(findFirst.mock.calls[0]?.[0]).toMatchObject({where:{id:projectId,codeProject:{ownerId,currentVersion:1,archivedAt:null}}});findFirst.mockRejectedValueOnce(Error("secret"));expect(await observeOwnedDevelopmentDatabase(client,scope)).toBe("unknown");});
});
