import {describe,expect,it,vi} from "vitest";
import { createHash } from "node:crypto";
vi.mock("server-only",()=>({}));
const h=vi.hoisted(()=>({reconcile:vi.fn(),observe:vi.fn(),reopen:vi.fn(),verifyOpen:vi.fn()}));
vi.mock("@zoeskoul/db",()=>({reconcileIndependentRuntimePrivileges:h.reconcile,deriveAppDatabaseNames:()=>({database:"zb_"+"a".repeat(40),migrationRole:"zb_"+"a".repeat(40)+"_m",runtimeRole:"zb_"+"a".repeat(40)+"_r"}),observeProductionRuntimeFence:h.observe,reopenProductionRuntime:h.reopen,verifyOpenProductionRuntime:h.verifyOpen}));
import {admitVerificationMigration,claimVerificationMigration,completeVerificationMigration,matchesMigrationHistory,observeStandaloneMigrationHistory,parseExpectedMigrationHistory,readVerificationMigrationRun,reopenProductionMigrationRuntime,verificationMigrationBindingFingerprint,type MigrationRunScope} from "./standaloneVerificationMigrationJournal";
import type {StandaloneDatabaseAdminConfiguration} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
const scope:MigrationRunScope={ownerId:"owner",projectId:"project-1",sourceVersion:2,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"b".repeat(64),resourceId:"resource-1",bindingFingerprint:"c".repeat(64)};
const history=[{name:"init",checksum:createHash("sha256").update("SELECT 1;").digest("hex")}],rows=history.map(x=>({...x,finished:true,rolledBack:false}));
const database="zb_"+"a".repeat(40),allocation="d".repeat(32);
type Client=Parameters<typeof admitVerificationMigration>[0];
function fixture(){let row:{status:string;meta:unknown}|null=null;const create=vi.fn(async({data}:{data:{status:string;meta:unknown}})=>{if(row)throw Error("duplicate");row={status:data.status,meta:data.meta};return {id:scope.attemptId};});const findFirst=vi.fn(async({where}:{where:{status:string}})=>row&&row.status===where.status?{meta:row.meta}:null);const updateMany=vi.fn(async({where,data}:{where:{status:string;meta:{equals:unknown}};data:{status:string}})=>{if(row?.status!==where.status||JSON.stringify(row?.meta)!==JSON.stringify(where.meta.equals))return {count:0};row={...row!,status:data.status};return {count:1};});
 const client={buildRun:{create,findFirst,updateMany}} as unknown as Client;
 const query=vi.fn(async(sql:string,_values?:unknown[])=>({rows:sql.includes("pg_control_system")?[{db:database,sid:"123",writable:true,direct:true,admin:true}]:sql.includes("pg_stat_activity")?[{active:"0"}]:sql.includes("_prisma_migrations")?rows:[]}));
 const admin:StandaloneDatabaseAdminConfiguration={fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async(_database,work)=>work({query})};
 h.reconcile.mockReset();
 h.reconcile.mockImplementation(async(_connect,_fence,_scope,authorize,verify)=>{if(!await authorize())throw Error("revoked");await verify({query});});
 return {client,create,findFirst,updateMany,query,admin,authorize:vi.fn(async()=>true)};}
describe("Durable verification migration journal",()=>{
 it("binds copied history to the credential fingerprint and distinguishes empty allocations",()=>{
  const resource={id:"resource-1",providerRef:allocation,secretRef:"runtime",migrationSecretRef:"migration",database,clusterSystemId:"123",expiresAtMs:123456};
  const key="s".repeat(40),target=[...history,{name:"next",checksum:"c".repeat(64)}];
  const copied=verificationMigrationBindingFingerprint(scope,resource,key,{baseline:history,target});
  expect(copied).toBe(verificationMigrationBindingFingerprint(scope,resource,key,{baseline:history,target}));
  expect(copied).not.toBe(verificationMigrationBindingFingerprint(scope,resource,key));
  expect(copied).not.toBe(verificationMigrationBindingFingerprint(scope,resource,key,{baseline:history,target:history}));
  expect(copied).not.toBe(verificationMigrationBindingFingerprint({...scope,sourceVersion:3},resource,key,{baseline:history,target}));
 });
 it("requires canonical unique history entries and exact checksum",()=>{expect(parseExpectedMigrationHistory(history)).toEqual(history);for(const value of [[],[...history,...history],[{...history[0],name:"../bad"}],[{...history[0],checksum:"x"}],[{...history[0],sql:"secret"}]])expect(parseExpectedMigrationHistory(value)).toBeNull();});
 it("matches only exact finished non-rolled-back history",()=>{expect(matchesMigrationHistory(history,rows)).toBe(true);for(const value of [[],[...rows,...rows],[{...rows[0],finished:false}],[{...rows[0],rolledBack:true}],[{...rows[0],checksum:"f".repeat(64)}],[{...rows[0],name:"extra"}]])expect(matchesMigrationHistory(history,value)).toBe(false);});
 it("allows one admission and one concurrent credential claim",async()=>{const f=fixture();await expect(claimVerificationMigration(f.client,scope)).rejects.toThrow();await admitVerificationMigration(f.client,scope,history);await expect(admitVerificationMigration(f.client,scope,history)).rejects.toThrow();const result=await Promise.allSettled([claimVerificationMigration(f.client,scope),claimVerificationMigration(f.client,scope)]);expect(result.filter(x=>x.status==="fulfilled")).toHaveLength(1);expect(await readVerificationMigrationRun(f.client,scope,"running")).toEqual({history});await expect(claimVerificationMigration(f.client,scope)).rejects.toThrow();});
 it("rejects stale binding and does not replace the claim",async()=>{const f=fixture();await admitVerificationMigration(f.client,scope,history);await expect(claimVerificationMigration(f.client,{...scope,bindingFingerprint:"f".repeat(64)})).rejects.toThrow();expect(f.updateMany).not.toHaveBeenCalled();});
 it("reconciles verified history and privileges before journal success",async()=>{const f=fixture();await admitVerificationMigration(f.client,scope,history);await claimVerificationMigration(f.client,scope);await completeVerificationMigration(f.client,scope,f.admin,database,allocation,f.authorize);expect(h.reconcile).toHaveBeenCalledOnce();expect(h.reconcile.mock.calls[0]?.[2]).toEqual({projectId:scope.projectId,environment:"verification",allocationId:allocation});expect(await readVerificationMigrationRun(f.client,scope,"succeeded")).toEqual({history});await expect(completeVerificationMigration(f.client,scope,f.admin,database,allocation,f.authorize)).rejects.toThrow();});
 it("retains running journal on history mismatch, privilege reconciliation failure or revoked source",async()=>{for(const reason of ["history","privileges","revoked"]){const f=fixture();await admitVerificationMigration(f.client,scope,history);await claimVerificationMigration(f.client,scope);if(reason==="history")f.query.mockResolvedValue({rows:[]});if(reason==="privileges")h.reconcile.mockRejectedValueOnce(Error("APP_DATABASE_RUNTIME_PRIVILEGES_MISSING"));if(reason==="revoked")f.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);await expect(completeVerificationMigration(f.client,scope,f.admin,database,allocation,f.authorize)).rejects.toThrow();expect(await readVerificationMigrationRun(f.client,scope,"running")).toEqual({history});}});
 it("reuses the exact independent history observer for development without modifying a journal",async()=>{const f=fixture();await observeStandaloneMigrationHistory({scope,environment:"development",admin:f.admin,database,allocationId:allocation,history});expect(f.query.mock.calls.map(c=>c[0])).toContain("BEGIN READ ONLY");expect(f.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");expect(f.create).not.toHaveBeenCalled();expect(f.updateMany).not.toHaveBeenCalled();});
 it("rejects a wrong database before connecting and rejects mismatched history",async()=>{const f=fixture();await expect(observeStandaloneMigrationHistory({scope,environment:"development",admin:f.admin,database:"other",allocationId:allocation,history})).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();await expect(observeStandaloneMigrationHistory({scope,environment:"development",admin:f.admin,database,allocationId:allocation,history:[{name:"init",checksum:"f".repeat(64)}]})).rejects.toThrow();expect(f.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");expect(f.updateMany).not.toHaveBeenCalled();});
 it("production runtime reopen observes the exact fence and verifies an already-open runtime without mutating it",async()=>{
  const f=fixture(),binding="e".repeat(64),fenceBinding="f".repeat(64);
  const input={scope,admin:f.admin,database,allocationId:allocation,history,fenceBinding,authorize:f.authorize};
  h.observe.mockReset();h.reopen.mockReset();h.verifyOpen.mockReset();
  // Already open: verify history/ACLs read-only, never call reopen again.
  h.observe.mockResolvedValue({state:"open",binding:null});h.verifyOpen.mockImplementation(async(_connect,_fence,_scope,authorize,verify)=>{expect(await authorize()).toBe(true);await verify({query:f.query});});
  await reopenProductionMigrationRuntime(input);
  expect(h.verifyOpen).toHaveBeenCalledOnce();expect(h.reopen).not.toHaveBeenCalled();
  // Suspended exact binding: reopen normally.
  h.observe.mockResolvedValue({state:"suspended",binding:fenceBinding});h.reopen.mockResolvedValue(undefined);h.verifyOpen.mockReset();
  await reopenProductionMigrationRuntime(input);
  expect(h.reopen).toHaveBeenCalledOnce();expect(h.verifyOpen).not.toHaveBeenCalled();
  // Unknown or wrong binding is denied before any mutation.
  for(const observed of [{state:"suspended",binding:"0".repeat(64)},{state:"open",binding:fenceBinding}]){
   h.observe.mockResolvedValue(observed);h.reopen.mockClear();
   await expect(reopenProductionMigrationRuntime(input)).rejects.toThrow();
   expect(h.reopen).not.toHaveBeenCalled();
  }
  f.authorize.mockResolvedValueOnce(false);
  await expect(reopenProductionMigrationRuntime(input)).rejects.toThrow();
  expect(h.reopen).not.toHaveBeenCalled();
 });

});
