import {describe,it,expect,vi,beforeEach} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {parseDatabaseBrowserScope,type DatabaseBrowserRequest,type DatabaseBrowserResult} from "./projectDatabaseBrowserContract";
const mocks=vi.hoisted(()=>({lock:vi.fn(),observe:vi.fn(),request:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./zoeAgentExecution",()=>({lockZoeAgentCommitExecution:mocks.lock,ZoeAgentExecutionError:class extends Error{}}));
vi.mock("./zoeDatabaseAllocationBinding",()=>({observeOwnedDevelopmentDatabaseBinding:mocks.observe,observeOwnedProductionDatabaseCommandBinding:mocks.observe}));
vi.mock("./projectDatabaseBrowserClient",()=>({requestProjectDatabaseBrowser:mocks.request}));
import type {ZoeDatabaseRecordCommand} from "./zoeDatabaseRecordCommand";
import {executeDurableDatabaseInsert,executeDurableDatabaseRecordCommand} from "./zoeDatabaseRecordCommandJournal";
const scope={ownerId:"owner",buildProjectId:"project",operationId:"zb:edit:project:abc",baseVersion:5,executionId:"root"};
const command={action:"insert" as const,table:"Products",values:[{column:"name",value:"secret-record-value"}]};
const binding="a".repeat(64),token="fixture."+"b".repeat(64);
const prep={kind:"rows" as const,table:"Products",columns:[],rows:[],offset:0,more:false,columnsTruncated:false,inserting:{token,columns:[]}};
function fixture(){
 let meta:Record<string,unknown>={kind:"zoe-agent-execution-v1",userId:scope.ownerId,operationId:scope.operationId,sourceVersion:scope.baseVersion,recoveryRoot:"root"};
 let otherRoot=false,failSettle=false,transactionOpen=false;
 const query=vi.fn(async(sql:TemplateStringsArray,..._values:unknown[])=>sql.join("?").startsWith("SELECT meta")?[{meta}]:sql.join("?").startsWith("SELECT id")?(otherRoot?[{id:"other"}]:[]):[]);
 const execute=vi.fn(async(sql:TemplateStringsArray,...values:unknown[])=>{const payload=JSON.parse(String(values[0])) as Record<string,unknown>;const state=(payload.databaseInsertReceipt as {state:string}).state;if(failSettle&&state!=="pending")throw Error("LOST_SETTLEMENT");meta={...meta,...payload};return 1;});
 const tx={$queryRaw:query,$executeRaw:execute};
 const transaction=vi.fn(async(work:(transactionClient:typeof tx)=>Promise<unknown>)=>{transactionOpen=true;try{return await work(tx);}finally{transactionOpen=false;}});
 const client={$transaction:transaction} as unknown as PrismaClient;
 const authorize=vi.fn(async()=>{});
 const run=(nextScope=scope,recovering=false,cmd:ZoeDatabaseRecordCommand=command)=>executeDurableDatabaseInsert(client,nextScope,"root",cmd,authorize,recovering);
 return {run,meta:()=>meta,setOtherRoot:()=>{otherRoot=true;},failSettle:()=>{failSettle=true;},isTransactionOpen:()=>transactionOpen,query,execute,transaction};
}
beforeEach(()=>{vi.resetAllMocks();mocks.lock.mockResolvedValue(undefined);mocks.observe.mockResolvedValue(binding);mocks.request.mockImplementation(async({request}:{request:DatabaseBrowserRequest}):Promise<DatabaseBrowserResult>=>request.action==="rows"?prep:{kind:"insert",changed:true});});
describe("existing BuildRun database command receipt",()=>{
 it("commits pending before private IO, stores only a digest and state, then recovers completed result without IO",async()=>{
  const f=fixture();mocks.request.mockImplementation(async({request}:{request:DatabaseBrowserRequest})=>{expect(f.isTransactionOpen()).toBe(false);expect(f.meta().databaseInsertReceipt).toMatchObject({state:"pending"});return request.action==="rows"?prep:{kind:"insert",changed:true};});
  expect(await f.run()).toBe("succeeded");expect(f.meta().databaseInsertReceipt).toMatchObject({state:"succeeded",digest:expect.stringMatching(/^[a-f0-9]{64}$/)});expect(JSON.stringify(f.meta())).not.toContain("secret-record-value");
  expect(await f.run({...scope,executionId:"replacement"},true)).toBe("succeeded");expect(mocks.request).toHaveBeenCalledTimes(2);expect(f.execute).toHaveBeenCalledTimes(2);
 });
 it("never redispatches an uncertain mutation from a recovered root",async()=>{
  const f=fixture();mocks.request.mockResolvedValueOnce(prep).mockRejectedValueOnce(Error("lost"));expect(await f.run()).toBe("unconfirmed");expect(f.meta().databaseInsertReceipt).toMatchObject({state:"pending"});
  expect(await f.run({...scope,executionId:"replacement"},true)).toBe("unconfirmed");expect(mocks.request).toHaveBeenCalledTimes(2);expect(f.execute).toHaveBeenCalledTimes(1);
 });
 it("refuses recovered legacy requests or competing roots with no new dispatch",async()=>{
  const f=fixture();expect(await f.run({...scope,executionId:"replacement"},true)).toBe("unconfirmed");f.setOtherRoot();expect(await f.run()).toBe("unconfirmed");expect(mocks.request).not.toHaveBeenCalled();expect(f.execute).not.toHaveBeenCalled();
 });
 it("fails closed when the logical command changes or settlement is lost",async()=>{
  const f=fixture();f.failSettle();expect(await f.run()).toBe("unconfirmed");expect(await f.run({...scope,executionId:"replacement"},true)).toBe("unconfirmed");await expect(f.run({...scope,executionId:"replacement"},true,{...command,values:[]})).rejects.toThrow("AGENT_EXECUTION_SCOPE_CHANGED");expect(mocks.request).toHaveBeenCalledTimes(2);
 });
 it("shares the same receipt across mutation types and preserves completed update recovery",async()=>{
  const f=fixture();const update:ZoeDatabaseRecordCommand={action:"update",table:"Products",target:{keyColumn:"id",keyValue:"7"},column:"name",value:"new"};
  mocks.request.mockResolvedValueOnce({...prep,inserting:undefined,target:{token}}).mockResolvedValueOnce({kind:"update",updated:true});
  expect(await f.run(scope,false,update)).toBe("succeeded");expect(await f.run({...scope,executionId:"replacement"},true,update)).toBe("succeeded");
  await expect(f.run({...scope,executionId:"replacement"},true,command)).rejects.toThrow("AGENT_EXECUTION_SCOPE_CHANGED");expect(mocks.request).toHaveBeenCalledTimes(2);
 });
 it("prepares and dispatches confirmed production insert, update and delete using the shared durable command receipt",async()=>{
  const target={keyColumn:"id",keyValue:"7"};
  const commands:ZoeDatabaseRecordCommand[]=[{...command,environment:"production"},{environment:"production",action:"update",table:"Products",target,column:"name",value:"new"},{environment:"production",action:"delete",table:"Products",target}];
  for(const cmd of commands){
   mocks.request.mockClear();const f=fixture();
   mocks.request.mockImplementation(async(input:unknown)=>{
    const parsed=parseDatabaseBrowserScope(input);expect(parsed?.environment).toBe("production");expect(parsed).not.toBeNull();
    if(!parsed||parsed.environment!=="production")throw Error("PRODUCTION_SCOPE_REQUIRED");
    if(parsed.request.action==="rows"){
     expect(parsed.commandPreparation).toBe(true);expect(parsed.editMode).toBe(true);
     expect(f.meta().databaseInsertReceipt).toMatchObject({state:"pending"});
     return cmd.action==="insert"?prep:{...prep,inserting:undefined,target:{token}};
    }
    expect(parsed?.confirmed).toBe(true);expect(parsed?.request).toMatchObject({action:cmd.action,token});
    return cmd.action==="update"?{kind:"update",updated:true}:{kind:cmd.action,changed:true};
   });
   expect(await f.run(scope,false,cmd)).toBe("succeeded");
   expect(await f.run({...scope,executionId:"replacement"},true,cmd)).toBe("succeeded");
   expect(mocks.request).toHaveBeenCalledTimes(2);
   expect(f.meta().databaseInsertReceipt).toMatchObject({state:"succeeded"});
  }
 });
 it("never repeats a production insertion after a lost response or a competing root",async()=>{
  const f=fixture(),cmd:ZoeDatabaseRecordCommand={...command,environment:"production"};
  mocks.request.mockResolvedValueOnce(prep).mockRejectedValueOnce(Error("lost"));
  expect(await f.run(scope,false,cmd)).toBe("unconfirmed");expect(await f.run({...scope,executionId:"replacement"},true,cmd)).toBe("unconfirmed");expect(mocks.request).toHaveBeenCalledTimes(2);
  const g=fixture();g.setOtherRoot();expect(await g.run(scope,false,cmd)).toBe("unconfirmed");expect(mocks.request).toHaveBeenCalledTimes(2);
 });
});
