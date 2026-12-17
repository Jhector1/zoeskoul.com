import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {HostedProductionRuntimeGrant} from "./hostedProductionRuntimeGrant";
const h=vi.hoisted(()=>({raw:vi.fn(),grant:vi.fn(),admin:vi.fn(),transport:vi.fn(),verify:vi.fn(),privileges:vi.fn(),observeFence:vi.fn(),derive:vi.fn(),connect:vi.fn(),handoff:vi.fn(),browse:vi.fn(),mutate:vi.fn(),development:vi.fn(),detached:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:h.raw,$transaction:async(fn:(tx:{$queryRaw:typeof h.raw})=>Promise<unknown>)=>fn({$queryRaw:h.raw})}}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:h.admin,verifyStandaloneDatabaseAdmission:h.verify,createStandaloneDatabaseCredentialResolver:()=>({withCommittedProductionBrowserCredential:h.handoff,withRuntimeCredential:h.development,withProductionRuntimeCredential:h.development,withMigrationCredential:h.development})}));
vi.mock("@zoeskoul/db",()=>({assertIndependentRuntimePrivileges:h.privileges,createStandalonePostgresAdminConnect:h.connect,deriveAppDatabaseNames:h.derive,observeProductionRuntimeFence:h.observeFence}));
vi.mock("./standaloneDatabaseTransport",()=>({configuredStandaloneDatabaseTransport:h.transport}));
vi.mock("./hostedProductionRuntimeGrant",()=>({projectHostedProductionRuntimeGrant:h.grant}));
vi.mock("./projectDatabaseBrowserQuery",()=>({browseProjectDatabase:h.browse,mutateProjectDatabaseRecord:h.mutate}));
vi.mock("./projectProductionDetachedRecovery",()=>({recoverDetachedProductionRecordMutation:h.detached}));
vi.mock("./projectDatabaseBrowserConfiguration",()=>({databaseBrowserConfiguration:()=>({secret:"9".repeat(64)})}));
import {readCommittedProductionDatabaseBrowser,editCommittedProductionDatabaseBrowser} from "./projectProductionDatabaseBrowserAuthority";
const grant:HostedProductionRuntimeGrant={ownerId:"owner",projectId:"project",hostname:"example.sites.zoebuild.test",operationId:"operation",sourceOperationId:"source-operation",deploymentId:"deployment",fence:"5",activationToken:"2026-12-16T00:00:00.000000+00:00",sourceVersion:3,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64),snapshotSha256:"c".repeat(64),allocationId:"d".repeat(32),resourceId:"resource",clusterSystemId:"123",database:"fixture_db",phase:"committed",issuedAtMs:0,expiresAtMs:0};
const names={database:grant.database,runtimeRole:"fixture_db_r",migrationRole:"fixture_db_m"};
const fence={applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"};
const proof={xid:"123456789",pid:123,started:"1780000000.123456",postmaster:"1779999999.123456"};
const checkpoint="1:0/ABC:"+proof.postmaster;
const checkpointRows={rows:[{timeline:"1",checkpoint:"0/ABC",postmaster:proof.postmaster}]};
const request={ownerId:grant.ownerId,projectId:grant.projectId,request:{action:"rows",table:"Products",offset:0}};
const result={kind:"rows",table:"Products",offset:0,columns:[{name:"id",type:"int4",preview:true}],rows:[["7"]],more:false,columnsTruncated:false};
const credential={purpose:"runtime",resourceId:grant.resourceId,allocationId:grant.allocationId,clusterSystemId:grant.clusterSystemId,database:names.database,username:names.runtimeRole,password:"e".repeat(64)};
const fresh=(patch:Partial<HostedProductionRuntimeGrant>={})=>({...grant,issuedAtMs:Date.now(),expiresAtMs:Date.now()+10000,...patch});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","0");h.raw.mockImplementation(async(parts:TemplateStringsArray,...args:unknown[])=>{const sql=parts.join("?");if(sql.startsWith('UPDATE "BuildProject"')||sql.includes('INSERT INTO "BuildProductionRecordInsertReceipt"')||sql.includes('UPDATE "BuildProductionRecordInsertReceipt"'))return [{id:args[0]}];if(sql.endsWith("AS busy"))return [{busy:false}];if(sql.startsWith('SELECT id,"transactionProof"'))return [];if(sql.endsWith("AS allowed"))return [{allowed:true}];return [{operationId:grant.operationId}];});h.grant.mockImplementation(async()=>fresh());h.admin.mockReturnValue({fence,connect:vi.fn(async(_db:string,work:(s:object)=>Promise<unknown>)=>work({query:vi.fn().mockResolvedValue(checkpointRows)}))});h.transport.mockReturnValue({host:"10.0.0.1",port:5432,caPem:"fixture"});h.derive.mockReturnValue(names);h.verify.mockResolvedValue(undefined);h.privileges.mockResolvedValue(undefined);h.observeFence.mockResolvedValue({state:"open",binding:null});h.handoff.mockImplementation(async(input,consume)=>{if(!await input.authorize(input.scope,"runtime"))throw Error("DENIED");return consume(credential);});h.connect.mockReturnValue(async(_database:string,work:(session:object)=>Promise<unknown>)=>work({}));h.browse.mockResolvedValue(result);});
afterEach(()=>vi.unstubAllEnvs());
describe("committed production database browser authority",()=>{
 it("binds the actual published revision and active generation and never generates edit tokens",async()=>{
  expect(await readCommittedProductionDatabaseBrowser(request)).toEqual(result);
  const [query,...args]=h.raw.mock.calls[0]!;expect(query.join("?")).toContain("pending.\"completedAt\" IS NULL");expect(query.join("?")).not.toContain("currentVersion");expect(args).toEqual(["project","owner"]);
  expect(h.handoff).toHaveBeenCalledWith(expect.objectContaining({scope:{ownerId:"owner",projectId:"project",sourceVersion:3,environment:"production"},resourceId:"resource",allocationId:grant.allocationId,selection:{operationId:"operation",deploymentId:"deployment",generation:"5",activationToken:grant.activationToken}}),expect.any(Function));
  expect(h.browse).toHaveBeenCalledWith({},names,request.request);expect(h.development).not.toHaveBeenCalled();expect(h.privileges).toHaveBeenCalledWith(expect.any(Function),fence,{projectId:"project",environment:"production",allocationId:grant.allocationId});
 });
 it("rejects write and preparation requests before any platform query",async()=>{
  for(const body of [{action:"delete",table:"Products",token:"abc."+"a".repeat(64)},{action:"rows",table:"Products",offset:0,prepareInsert:true},{action:"rows",table:"Products",offset:0,schemaOnly:true}])await expect(readCommittedProductionDatabaseBrowser({...request,request:body})).rejects.toThrow("DATABASE_BROWSER_INVALID");
  expect(h.raw).not.toHaveBeenCalled();
 });
 it("denies absent or ambiguous active operations without vault or app cluster access",async()=>{
  for(const rows of [[],[{operationId:"operation"},{operationId:"other"}]]){h.raw.mockResolvedValueOnce(rows);await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();}
  expect(h.grant).not.toHaveBeenCalled();expect(h.handoff).not.toHaveBeenCalled();expect(h.verify).not.toHaveBeenCalled();
 });
 it("denies pending, stale, foreign, or unavailable grants",async()=>{
  for(const g of [null,fresh({phase:"pending",activationToken:null}),fresh({expiresAtMs:0}),fresh({ownerId:"other"}),fresh({projectId:"other"}),fresh({operationId:"other"}),fresh({clusterSystemId:"789"})]){h.grant.mockResolvedValueOnce(g);await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();}
  expect(h.handoff).not.toHaveBeenCalled();expect(h.verify).not.toHaveBeenCalled();
 });
 it("denies unavailable transport or privilege preflight before credential handoff",async()=>{
  h.transport.mockReturnValueOnce(null);await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();
  h.observeFence.mockResolvedValueOnce({state:"suspended",binding:"f".repeat(64)});await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();expect(h.handoff).not.toHaveBeenCalled();
  h.privileges.mockRejectedValueOnce(Error("FENCED"));await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow("FENCED");expect(h.handoff).not.toHaveBeenCalled();
 });
 it("discards records if publication, allocation or ownership changes during the read",async()=>{
  for(const patch of [{fence:"6"},{allocationId:"f".repeat(32)},{ownerId:"other"},{sourceVersion:4},{deploymentId:"other"}]){
   h.grant.mockImplementation(async()=>fresh());h.browse.mockImplementationOnce(async()=>{h.grant.mockImplementation(async()=>fresh(patch));return result;});
   await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();
  }
 });
 it("rejects accidental production mutation metadata in a read result",async()=>{
  for(const key of ["editing","inserting","target"]){h.browse.mockResolvedValueOnce({...result,[key]:null});await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();}
 });
 it("rejects credential mismatches before connecting",async()=>{
  h.handoff.mockImplementationOnce(async(_input,consume)=>consume({...credential,username:names.migrationRole}));
  await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();expect(h.connect).not.toHaveBeenCalled();
 });
});

const edit={...request,confirmed:true as const,request:{action:"update",table:"Products",column:"name",token:"abc."+"a".repeat(64),value:"new"}};
it("keeps live editing disabled unless the private authority explicitly enables it",async()=>{
 await expect(readCommittedProductionDatabaseBrowser({...request,editMode:true})).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");
 await expect(editCommittedProductionDatabaseBrowser(edit)).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");
 expect(h.raw).not.toHaveBeenCalled();expect(h.mutate).not.toHaveBeenCalled();
});
it("binds editing keys and the insert claim callback to the exact publication and allocation",async()=>{
 vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","1");
 await readCommittedProductionDatabaseBrowser({...request,editMode:true});
 const original=h.browse.mock.calls.at(-1)![3];expect(original.production).toBe(true);expect(original.recoverSameSessionOutcome).toBe(true);expect(Buffer.isBuffer(original.key)).toBe(true);expect(typeof original.claimInsert).toBe("function");
 h.mutate.mockImplementation(async(_s,_n,r,context)=>{expect(context.key.equals(original.key)).toBe(true);expect(await context.authorize()).toBe(true);expect(await context.claimRowMutation(r,proof)).toBe(true);await context.onOutcome("committed");return {kind:"update",updated:true};});
 expect(await editCommittedProductionDatabaseBrowser(edit)).toEqual({kind:"update",updated:true});
 for(const patch of [{fence:"6"},{deploymentId:"other"}]){
  h.grant.mockImplementation(async()=>fresh(patch));await readCommittedProductionDatabaseBrowser({...request,editMode:true});expect(h.browse.mock.calls.at(-1)![3].key.equals(original.key)).toBe(false);
 }
 h.grant.mockImplementation(async()=>fresh({allocationId:"f".repeat(32)}));await expect(readCommittedProductionDatabaseBrowser({...request,editMode:true})).rejects.toThrow();
 h.grant.mockImplementation(async()=>fresh());h.browse.mockResolvedValueOnce({...result,target:{token:"bad"}});await expect(readCommittedProductionDatabaseBrowser({...request,editMode:true})).rejects.toThrow();
});
it("denies unconfirmed writes and edit-mode writes before accessing platform",async()=>{
 vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","1");
 const {confirmed,...unconfirmed}=edit;
 for(const input of [unconfirmed,{...unconfirmed,editMode:true as const},{...unconfirmed,request:{action:"insert",table:"Products",token:edit.request.token,values:[]}}])await expect(editCommittedProductionDatabaseBrowser(input)).rejects.toThrow("DATABASE_BROWSER_INVALID");
 expect(h.raw).not.toHaveBeenCalled();
});
it("revokes write authorization when publication or operational readiness changes",async()=>{
 vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","1");
 h.mutate.mockImplementation(async(_s,_n,_r,context)=>{expect(await context.authorize()).toBe(true);h.grant.mockImplementation(async()=>fresh({fence:"6"}));expect(await context.authorize()).toBe(false);throw Error("DENIED");});
 await expect(editCommittedProductionDatabaseBrowser(edit)).rejects.toThrow("DENIED");
 h.grant.mockImplementation(async()=>fresh());h.mutate.mockImplementation(async(_s,_n,_r,context)=>{vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","0");expect(await context.authorize()).toBe(false);throw Error("DENIED");});
 await expect(editCommittedProductionDatabaseBrowser(edit)).rejects.toThrow("DENIED");
});

it("settles only an acknowledged claimed insert and refuses replay after an ambiguous dispatch",async()=>{
 vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","1");
 const receipts=new Set<string>();const pending=new Set<string>();let settlements=0,dispatches=0;
 h.raw.mockImplementation(async(parts:TemplateStringsArray,...args:unknown[])=>{
  const sql=parts.join("?");if(sql.startsWith('UPDATE "BuildProject"'))return [{id:args[0]}];if(sql.endsWith("AS busy"))return [{busy:pending.size>0}];if(sql.startsWith('SELECT id,"transactionProof"'))return [];if(sql.endsWith("AS allowed"))return [{allowed:true}];if(sql.includes('INSERT INTO "BuildProductionRecordInsertReceipt"')){const id=String(args[0]);if(receipts.has(id))return [];receipts.add(id);pending.add(id);return [{id}];}
  if(sql.includes('UPDATE "BuildProductionRecordInsertReceipt"')){settlements++;pending.delete(String(args[0]));return [{id:args[0]}];}
  return [{operationId:grant.operationId}];
 });
 const insert={...edit,request:{action:"insert",table:"Products",token:"abc."+"a".repeat(64),values:[{column:"name",value:"first"}]}};
 h.mutate.mockImplementation(async(_s,_n,r,context)=>{if(!await context.claimInsert(r,proof))return {kind:"insert",changed:false};dispatches++;await context.onOutcome("committed");return {kind:"insert",changed:true};});
 expect(await editCommittedProductionDatabaseBrowser(insert)).toEqual({kind:"insert",changed:true});
 expect(await editCommittedProductionDatabaseBrowser(insert)).toEqual({kind:"insert",changed:false});expect(dispatches).toBe(1);expect(settlements).toBe(1);
 const uncertain={...insert,request:{...insert.request,token:"def."+"b".repeat(64)}};
 h.mutate.mockImplementationOnce(async(_s,_n,r,context)=>{expect(await context.claimInsert(r,proof)).toBe(true);dispatches++;throw Error("COMMIT_UNKNOWN");});
 await expect(editCommittedProductionDatabaseBrowser(uncertain)).rejects.toThrow("COMMIT_UNKNOWN");
 expect(await editCommittedProductionDatabaseBrowser(uncertain)).toEqual({kind:"insert",changed:false});expect(dispatches).toBe(2);expect(settlements).toBe(1);
});

it("does not dispatch a row change if a publication is admitted",async()=>{
 vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","1");
 h.raw.mockImplementation(async(parts:TemplateStringsArray,...args:unknown[])=>{const sql=parts.join("?");if(sql.startsWith('UPDATE "BuildProject"'))return [{id:args[0]}];if(sql.endsWith("AS busy"))return [{busy:false}];if(sql.startsWith('SELECT id,"transactionProof"'))return [];if(sql.endsWith("AS allowed"))return [{allowed:false}];return [{operationId:grant.operationId}];});
 h.mutate.mockImplementation(async(_s,_n,r,context)=>({kind:"update",updated:await context.claimRowMutation(r,proof)}));
 expect(await editCommittedProductionDatabaseBrowser(edit)).toEqual({kind:"update",updated:false});
 expect(h.raw.mock.calls.some(c=>c[0].join("?").includes('INSERT INTO "BuildProductionRecordInsertReceipt"'))).toBe(false);
});

it("settles acknowledged rollback despite revoked authorization, but does not infer an outcome from an exception",async()=>{
 vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","1");
 const terminal=()=>h.raw.mock.calls.filter(c=>c[0].join("?").includes('UPDATE "BuildProductionRecordInsertReceipt"'));
 h.mutate.mockImplementationOnce(async(_s,_n,r,c)=>{expect(await c.claimRowMutation(r,proof)).toBe(true);h.grant.mockImplementation(async()=>fresh({fence:"6"}));expect(await c.authorize()).toBe(false);await c.onOutcome("rolled_back");throw Error("CONSTRAINT_OR_REVOKED");});
 await expect(editCommittedProductionDatabaseBrowser(edit)).rejects.toThrow("CONSTRAINT_OR_REVOKED");expect(terminal()).toHaveLength(1);expect(terminal()[0]![0].join("?")).toContain(`"state"='rolled_back'`);
 h.grant.mockImplementation(async()=>fresh());h.mutate.mockImplementationOnce(async(_s,_n,r,c)=>{expect(await c.claimRowMutation(r,proof)).toBe(true);throw Error("COMMIT_UNKNOWN");});
 await expect(editCommittedProductionDatabaseBrowser(edit)).rejects.toThrow("COMMIT_UNKNOWN");expect(terminal()).toHaveLength(1);
});
it("does not settle an unacknowledged normal response or replay after transport close failure",async()=>{
 vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","1");
 const terminal=()=>h.raw.mock.calls.filter(c=>c[0].join("?").includes('UPDATE "BuildProductionRecordInsertReceipt"'));
 h.mutate.mockImplementationOnce(async(_s,_n,r,c)=>{expect(await c.claimRowMutation(r,proof)).toBe(true);return {kind:"update",updated:true};});
 await expect(editCommittedProductionDatabaseBrowser(edit)).rejects.toThrow();expect(terminal()).toHaveLength(0);
 h.connect.mockReturnValueOnce(async(_db:string,work:(session:object)=>Promise<unknown>)=>{await work({});throw Error("CLOSE_UNKNOWN");});
 h.mutate.mockImplementationOnce(async(_s,_n,r,c)=>{expect(await c.claimRowMutation(r,proof)).toBe(true);await c.onOutcome("committed");return {kind:"update",updated:true};});
 await expect(editCommittedProductionDatabaseBrowser(edit)).rejects.toThrow("CLOSE_UNKNOWN");expect(terminal()).toHaveLength(1);expect(terminal()[0]![0].join("?")).toContain(`"state"='succeeded'`);
});

it("recovers exact pending proof on an authorized production read even with writes disabled",async()=>{
 const query=vi.fn().mockResolvedValue({rows:[{status:"committed"}]});
 const receiptId="a".repeat(64);let settlement=0;let binding:unknown;
 h.raw.mockImplementation(async(parts:TemplateStringsArray,...args:unknown[])=>{
  const sql=parts.join("?");
  if(sql.startsWith('SELECT id,"transactionProof"')){binding=args[2];return [{id:receiptId,transactionProof:JSON.stringify({proof,checkpoint})}];}
  if(sql.startsWith('UPDATE "BuildProductionRecordInsertReceipt"')){settlement++;expect(args).toEqual(["succeeded",receiptId,"project","owner",binding,JSON.stringify({proof,checkpoint})]);return [{id:receiptId}];}
  return [{operationId:grant.operationId}];
 });
 h.connect.mockReturnValue(async(_database:string,work:(session:object)=>Promise<unknown>)=>work({query}));
 expect(await readCommittedProductionDatabaseBrowser(request)).toEqual(result);
 expect(settlement).toBe(1);expect(query).toHaveBeenCalledTimes(1);expect(h.mutate).not.toHaveBeenCalled();
 h.admin.mockReturnValueOnce({fence,connect:vi.fn(async(_db:string,work:(s:object)=>Promise<unknown>)=>work({query:vi.fn().mockResolvedValue({rows:[{...checkpointRows.rows[0],checkpoint:"0/DEF"}]})}))});
 expect(await readCommittedProductionDatabaseBrowser(request)).toEqual(result);expect(settlement).toBe(1);
 query.mockImplementationOnce(async()=>{h.grant.mockImplementation(async()=>fresh({fence:"6"}));return {rows:[{status:"committed"}]};});
 await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();expect(settlement).toBe(1);
});

it("attempts detached reconciliation only for a denied read-only production table list and never returns unpublished records",async()=>{
 h.grant.mockResolvedValue(null);h.detached.mockResolvedValue(true);
 await expect(readCommittedProductionDatabaseBrowser({...request,request:{action:"tables"}})).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");
 expect(h.detached).toHaveBeenCalledExactlyOnceWith("owner","project");expect(h.browse).not.toHaveBeenCalled();expect(h.handoff).not.toHaveBeenCalled();
 await expect(readCommittedProductionDatabaseBrowser(request)).rejects.toThrow();await expect(readCommittedProductionDatabaseBrowser({...request,request:{action:"tables"},editMode:true})).rejects.toThrow();expect(h.detached).toHaveBeenCalledTimes(1);
});
it("allows private exact-key or insert preparation only while writes are enabled and without record values",async()=>{
 const prepare={...request,editMode:true as const,commandPreparation:true as const,request:{action:"rows",table:"Products",offset:0,prepareTarget:{keyColumn:"id",keyValue:"7"}}};
 await expect(readCommittedProductionDatabaseBrowser(prepare)).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");
 vi.stubEnv("ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED","1");
 const response={...result,rows:[],target:{token:edit.request.token}};
 h.browse.mockResolvedValueOnce(response);
 expect(await readCommittedProductionDatabaseBrowser(prepare)).toEqual(response);
 expect(h.browse.mock.calls.at(-1)![3].production).toBe(true);
 h.browse.mockResolvedValueOnce({...response,rows:[["private value"]]});
 await expect(readCommittedProductionDatabaseBrowser(prepare)).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");
 h.browse.mockResolvedValueOnce({...response,editing:{}});
 await expect(readCommittedProductionDatabaseBrowser(prepare)).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");
});
