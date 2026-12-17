import {beforeEach,describe,expect,it,vi} from "vitest";
const h=vi.hoisted(()=>({project:vi.fn(),raw:vi.fn(),binding:vi.fn(),admin:vi.fn(),connect:vi.fn(),verify:vi.fn(),query:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:h.project},$queryRaw:h.raw}}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:h.admin,readOwnedProductionDatabaseBinding:h.binding,verifyStandaloneDatabaseAdmission:h.verify}));
vi.mock("./projectDatabaseBrowserConfiguration",()=>({databaseBrowserConfiguration:()=>({secret:"9".repeat(64)})}));
import {recoverDetachedProductionRecordMutation} from "./projectProductionDetachedRecovery";
import {productionAllocationRecoveryBinding} from "./projectProductionRecordInsertJournal";
const allocation={ownerId:"owner",projectId:"project",resourceId:"resource",allocationId:"d".repeat(32),database:"fixture",clusterSystemId:"123"};
const key=productionAllocationRecoveryBinding("9".repeat(64),allocation);
const proof={xid:"123456789",pid:12,started:"1780000000.000000",postmaster:"1779999999.000000"},checkpoint="1:0/ABC:"+proof.postmaster;
const receipt={id:"a".repeat(64),transactionProof:JSON.stringify({proof,checkpoint})};
const project={id:"project",codeProject:{currentVersion:7},resources:[{id:"resource",providerRef:allocation.allocationId,status:"ready"}]};
const settle=()=>h.raw.mock.calls.filter(c=>c[0].join("?").startsWith('UPDATE "BuildProductionRecordInsertReceipt"'));
beforeEach(()=>{vi.resetAllMocks();h.project.mockResolvedValue(project);h.binding.mockResolvedValue(allocation);h.admin.mockReturnValue({fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:h.connect});h.connect.mockImplementation(async(_db:string,run:(s:{query:typeof h.query})=>Promise<unknown>)=>run({query:h.query}));h.verify.mockResolvedValue(undefined);h.query.mockImplementation(async(sql:string)=>sql.includes("pg_xact_status")?{rows:[{status:"committed"}]}:{rows:[{timeline:"1",checkpoint:"0/ABC",postmaster:proof.postmaster}]});h.raw.mockImplementation(async(parts:TemplateStringsArray,...args:unknown[])=>parts.join("?").startsWith("SELECT")?(args[2]===key?[receipt]:[]):[{id:receipt.id}]);});
describe("allocation-bound detached production recovery",()=>{
 it("settles proven metadata with the current owned allocation, without an active publication or runtime login",async()=>{
  expect(await recoverDetachedProductionRecordMutation("owner","project")).toBe(true);
  expect(h.binding).toHaveBeenCalledWith(expect.anything(),{ownerId:"owner",projectId:"project",sourceVersion:7,environment:"production"},expect.anything(),"resource");
  expect(h.project.mock.calls[0]![0].where.codeProject).toMatchObject({ownerId:"owner",visibility:"private",scopeKind:"personal",archivedAt:null});
  expect(h.connect).toHaveBeenCalledWith("fixture",expect.any(Function));expect(h.query).toHaveBeenCalledTimes(2);expect(h.connect).toHaveBeenCalledWith("postgres",expect.any(Function));
  const [sql,params]=h.query.mock.calls[0]!;expect(sql).toContain("pg_catalog.pg_control_checkpoint");expect(sql).toContain("pg_catalog.pg_control_system");expect(sql).toContain("pg_catalog.pg_xact_status");expect(sql).toContain("rolsuper");expect(sql).not.toContain("public.");expect(params).toEqual(["fixture","123",proof.postmaster,checkpoint,proof.pid,proof.started,proof.xid]);
  expect(settle()).toHaveLength(1);expect(settle()[0]!.slice(1)).toEqual(["succeeded",receipt.id,"project","owner",key,receipt.transactionProof]);
 });
 it("rejects an unowned, non-ready, duplicate or mismatched allocation before metadata IO",async()=>{
  for(const value of [null,{...project,resources:[]},{...project,resources:[...project.resources,...project.resources]},{...project,resources:[{...project.resources[0],status:"provisioning"}]}]){h.project.mockResolvedValueOnce(value);expect(await recoverDetachedProductionRecordMutation("owner","project")).toBe(false);}
  h.binding.mockResolvedValueOnce({...allocation,allocationId:"e".repeat(32)});expect(await recoverDetachedProductionRecordMutation("owner","project")).toBe(false);expect(h.connect).not.toHaveBeenCalled();expect(settle()).toHaveLength(0);
 });
 it("does not settle unknown outcomes, missing proof, wrong binding or changed ownership",async()=>{
  h.query.mockResolvedValueOnce({rows:[{status:null}]});expect(await recoverDetachedProductionRecordMutation("owner","project")).toBe(false);
  h.raw.mockResolvedValueOnce([{...receipt,transactionProof:"invalid"}]);expect(await recoverDetachedProductionRecordMutation("owner","project")).toBe(false);
  h.raw.mockResolvedValueOnce([]);expect(await recoverDetachedProductionRecordMutation("owner","project")).toBe(false);
  h.query.mockResolvedValueOnce({rows:[{status:"committed"}]}).mockResolvedValueOnce({rows:[{timeline:"1",checkpoint:"0/DEF",postmaster:proof.postmaster}]});expect(await recoverDetachedProductionRecordMutation("owner","project")).toBe(false);
  h.query.mockImplementationOnce(async()=>{h.project.mockResolvedValue(null);return {rows:[{status:"committed"}]};});expect(await recoverDetachedProductionRecordMutation("owner","project")).toBe(false);expect(settle()).toHaveLength(0);
 });
 it("domain separates recovery from mutation keys and rejects any different allocation identity",()=>{
  for(const patch of [{ownerId:"other"},{projectId:"other"},{resourceId:"other"},{allocationId:"e".repeat(32)},{database:"other"},{clusterSystemId:"456"}])expect(productionAllocationRecoveryBinding("9".repeat(64),{...allocation,...patch})).not.toBe(key);
  expect(productionAllocationRecoveryBinding("8".repeat(64),allocation)).not.toBe(key);
 });
});
