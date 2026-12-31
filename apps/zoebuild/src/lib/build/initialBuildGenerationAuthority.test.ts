import {describe,it,expect,vi,beforeEach} from "vitest";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {readFileSync} from "node:fs";
vi.mock("server-only",()=>({}));
import {claimZoeAgentExecution,stopZoeAgentExecution} from "./zoeAgentExecution";
import {initialGenerationIdentity,readQueuedInitialBuildGeneration,consumeQueuedInitialBuildGeneration,readOwnedInitialBuildGeneration,readRecoverableInitialBuildGeneration,initialHomepageAttemptScope,hasRetainedInitialStarter} from "./initialBuildGenerationAuthority";
const scope={ownerId:"owner",buildProjectId:"project",operationId:"12345678-1234-4234-8234-123456789abc"};
const request={operationId:scope.operationId,prompt:"Build a store"};
const identity=initialGenerationIdentity(scope.ownerId,request);
const find=vi.fn(),message=vi.fn(),update=vi.fn();
const tx={buildRun:{findFirst:find,updateMany:update},zoeBuildChatMessage:{findUnique:message}} as unknown as Prisma.TransactionClient;
beforeEach(()=>{vi.resetAllMocks();find.mockResolvedValue({meta:identity.meta});message.mockResolvedValue({role:"user",savedVersion:0,text:request.prompt});update.mockResolvedValue({count:1});});
describe("GEN13B initial dispatch authority",()=>{
 it("reads only the queued exact owner, revision, stack and creation key",async()=>{
  expect(await readQueuedInitialBuildGeneration(tx,scope)).toEqual(request);
  expect(find).toHaveBeenCalledWith({where:{id:identity.runId,buildProjectId:scope.buildProjectId,provider:"zoebuild-initial-generation-v1",operation:"generate",status:"queued",errorCode:null,buildProject:{is:{status:"draft",stackId:"tanstack-start-v1",codeProject:{is:{ownerId:scope.ownerId,archivedAt:null,currentVersion:0,visibility:"private",shareToken:null,scopeKind:"personal",revisions:{none:{}},creationRequestKey:identity.creationKey}}}}},select:{meta:true}});
 });
 it("rejects missing queued row, wrong owner metadata, extra metadata and changed prompt",async()=>{
  find.mockResolvedValueOnce(null);expect(await readQueuedInitialBuildGeneration(tx,scope)).toBeNull();
  find.mockResolvedValueOnce({meta:{...identity.meta,userId:"other"}});expect(await readQueuedInitialBuildGeneration(tx,scope)).toBeNull();
  find.mockResolvedValueOnce({meta:{...identity.meta,extra:true}});expect(await readQueuedInitialBuildGeneration(tx,scope)).toBeNull();
  message.mockResolvedValueOnce({role:"user",savedVersion:0,text:"changed"});expect(await readQueuedInitialBuildGeneration(tx,scope)).toBeNull();
  expect(update).not.toHaveBeenCalled();
 });
 it("rejects changed or malformed launch input before queue consumption",async()=>{
  expect(await consumeQueuedInitialBuildGeneration(tx,{...scope,prompt:"different"})).toBe(false);
  expect(await consumeQueuedInitialBuildGeneration(tx,{...scope,operationId:"bad",prompt:request.prompt})).toBe(false);
  expect(update).not.toHaveBeenCalled();
 });
 it("consumes exactly once through a status CAS; generation outcome is a separate row",async()=>{
  expect(await consumeQueuedInitialBuildGeneration(tx,{...scope,prompt:request.prompt})).toBe(true);
  expect(update).toHaveBeenCalledWith({where:{id:identity.runId,buildProjectId:scope.buildProjectId,provider:"zoebuild-initial-generation-v1",operation:"generate",status:"queued",errorCode:null,meta:{equals:identity.meta}},data:expect.objectContaining({status:"succeeded"})});
  update.mockResolvedValueOnce({count:0});expect(await consumeQueuedInitialBuildGeneration(tx,{...scope,prompt:request.prompt})).toBe(false);
 });
 it("consumes a requeued initial request only through its exact new execution epoch",async()=>{
  const epoch="12345678-1234-4234-8234-123456789abd";
  const meta={...identity.meta,queueExecutionId:epoch,continuationGrant:{fixture:true}};
  find.mockResolvedValue({meta});
  expect(await consumeQueuedInitialBuildGeneration(tx,{...scope,prompt:request.prompt,executionId:scope.operationId})).toBe(false);
  expect(update).not.toHaveBeenCalled();
  expect(await consumeQueuedInitialBuildGeneration(tx,{...scope,prompt:request.prompt,executionId:epoch})).toBe(true);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({meta:{equals:meta}}),data:expect.objectContaining({meta:identity.meta,status:"succeeded"})}));
  find.mockResolvedValue({meta:{...meta,queueExecutionId:"bad"}});
  expect(await readQueuedInitialBuildGeneration(tx,scope)).toBeNull();
 });
 it("keeps consumption inside the canonical admission transaction before the actual execution row",()=>{
  const source=readFileSync(new URL("./zoeAgentExecution.ts",import.meta.url),"utf8");
  const claim=source.slice(source.indexOf("export async function claimZoeAgentExecution"),source.indexOf("async function appendChatRow"));
  expect(claim.indexOf("FOR UPDATE OF b FOR SHARE OF c")).toBeLessThan(claim.indexOf("consumeQueuedInitialBuildGeneration(tx,"));
  expect(claim.indexOf("consumeQueuedInitialBuildGeneration(tx,")).toBeLessThan(claim.indexOf("await tx.buildRun.create"));
  expect(claim).toContain('requireZoeAiBillingOperationId({supplied:initial.operationId,purpose:"edit",projectId:buildProjectId})!==operationId');
 });
 it("routes only validated initial input through the existing authenticated intent path",()=>{
  const source=readFileSync(new URL("./zoeAssistantIntentService.ts",import.meta.url),"utf8");
  expect(source).toContain("initialLaunch&&(!continueRequested||baseVersion!==0");
  expect(source).not.toContain("previous.length!==0||suppliedConversation.length!==0");
  expect(source).toContain("suppliedConversation.length > 6");
  expect(source).toContain("initialGeneration:{operationId:initialOperation,prompt,funding:");
  expect(source.indexOf("claimZoeAgentExecution({client:")).toBeLessThan(source.indexOf("createZoeConversationTransport({userId:access.userId!"));
 });
 it("uses the existing create route with fresh session authority and strict body shape",()=>{
  const source=readFileSync(new URL("../../app/api/build/projects/route.ts",import.meta.url),"utf8");
  expect(source).toContain('Object.keys(body).length!==1||!initial');
  expect(source).toContain('fresh.userId!==userId');
  expect(source.indexOf('fresh=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true})')).toBeLessThan(source.indexOf('await createInitialBuildGeneration({access:fresh'));
 });
});

/** The mock transaction serializes the same project lock and restores its state
 * on failure. This is an orchestration regression, not real PostgreSQL proof. */
it("admits exactly one concurrent initial dispatch and rolls back a failed execution insertion",async()=>{
  let queued=true,active=false,fail=false,tail=Promise.resolve();
  const t={$queryRaw:vi.fn(async()=>[{id:scope.buildProjectId}]),buildRun:{
    findUnique:vi.fn(async()=>null),
    findFirst:vi.fn(async({where}:{where:{operation:string;provider?:string;status?:string}})=>{
      if(where.operation==="ai_edit"&&where.status==="running")return active?{id:"active"}:null;
      if(where.operation==="generate"&&where.provider==="zoebuild-initial-generation-v1"&&where.status==="queued")return queued?{meta:identity.meta}:null;
      // A queued homepage launch is not a saved-source submission. Honor
      // the provider predicate rather than matching any generate operation.
      return null;
    }),
    updateMany:vi.fn(async()=>{if(!queued)return {count:0};queued=false;return {count:1};}),
    create:vi.fn(async()=>{if(fail)throw Error("insert failed");active=true;return {id:"active"};})},
    zoeBuildChatMessage:{findUnique:vi.fn(async()=>({role:"user",savedVersion:0,text:request.prompt}))}};
  const client={$transaction(fn:(value:typeof t)=>Promise<unknown>){
    const work=tail.then(async()=>{const prior=[queued,active];try{return await fn(t);}catch(e){[queued,active]=prior as [boolean,boolean];throw e;}});
    tail=work.then(()=>{},()=>{});return work;
  }} as unknown as PrismaClient;
  const args=(executionId:string)=>({client,userId:scope.ownerId,buildProjectId:scope.buildProjectId,executionId,
    operationId:`zb:edit:${scope.buildProjectId}:${scope.operationId}`,sourceVersion:0,continuationRequested:true,initialGeneration:request});
  fail=true;await expect(claimZoeAgentExecution(args("12345678-1234-4234-8234-123456789abd"))).rejects.toThrow("insert failed");
  expect(queued).toBe(true);expect(active).toBe(false);fail=false;
  const results=await Promise.allSettled([claimZoeAgentExecution(args("12345678-1234-4234-8234-123456789abe")),claimZoeAgentExecution(args("12345678-1234-4234-8234-123456789abf"))]);
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);expect(queued).toBe(false);expect(active).toBe(true);
  active=false;await expect(claimZoeAgentExecution(args("12345678-1234-4234-8234-123456789ab0"))).rejects.toMatchObject({code:"AGENT_EXECUTION_SCOPE_CHANGED"});
});

it("discovers the exact owned receipt and never treats a consumed launch as queued",async()=>{
  const codeFind=vi.fn().mockResolvedValue({creationRequestKey:identity.creationKey,currentVersion:0});
  const client={...tx,codeProject:{findFirst:codeFind}} as unknown as Prisma.TransactionClient;
  const lookup={ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,codeProjectId:"source"};
  expect(await readOwnedInitialBuildGeneration(client,lookup)).toEqual({operationId:scope.operationId,queued:request});
  expect(codeFind).toHaveBeenCalledWith({where:{id:"source",ownerId:scope.ownerId,archivedAt:null,buildProject:{is:{id:scope.buildProjectId,status:{not:"archived"},stackId:"tanstack-start-v1"}}},select:{creationRequestKey:true,currentVersion:true}});
  find.mockResolvedValueOnce({meta:identity.meta}).mockResolvedValueOnce(null).mockResolvedValueOnce(null);expect(await readOwnedInitialBuildGeneration(client,lookup)).toEqual({operationId:scope.operationId,queued:null});
  codeFind.mockResolvedValueOnce({creationRequestKey:identity.creationKey,currentVersion:3});
  expect(await readOwnedInitialBuildGeneration(client,lookup)).toEqual({operationId:scope.operationId,queued:null});
  codeFind.mockResolvedValueOnce(null);expect(await readOwnedInitialBuildGeneration(client,lookup)).toBeNull();
  expect(initialHomepageAttemptScope("owner")).not.toBe(initialHomepageAttemptScope("other"));
  expect(update).not.toHaveBeenCalled();
});

it("fences independent preview bootstrap only for the exact owned initial starter",async()=>{
  const codeFind=vi.fn().mockResolvedValueOnce({id:"source"}).mockResolvedValueOnce(null);
  const client={codeProject:{findFirst:codeFind}} as unknown as Prisma.TransactionClient;
  expect(await hasRetainedInitialStarter(client,{ownerId:scope.ownerId,buildProjectId:scope.buildProjectId})).toBe(true);
  expect(codeFind).toHaveBeenCalledWith({where:{ownerId:scope.ownerId,archivedAt:null,currentVersion:0,creationRequestKey:{startsWith:"zb:initial:v1:"},buildProject:{is:{id:scope.buildProjectId,status:"draft",stackId:"tanstack-start-v1"}}},select:{id:true}});
  expect(await hasRetainedInitialStarter(client,{ownerId:"another-owner",buildProjectId:scope.buildProjectId})).toBe(false);
});


it("recovers post-handoff only with the installed checkpoint fence and original funding",async()=>{
 const cp=vi.fn().mockResolvedValue(null),runs=vi.fn();
 const client={...tx,buildRun:{...tx.buildRun,findMany:runs},zoeBuildAgentCheckpoint:{findFirst:cp}} as unknown as Prisma.TransactionClient;
 find.mockResolvedValue({meta:identity.meta});
 const meta={initialFunding:"paid",initialHandoffStarted:true,initialCheckpointFence:1};
 runs.mockResolvedValue([{status:"failed",completedAt:new Date(),meta}]);
 expect(await readRecoverableInitialBuildGeneration(client,{...scope,funding:"paid"})).toEqual(request);
 expect(await readRecoverableInitialBuildGeneration(client,{...scope,funding:"free_generation"})).toBeNull();
 cp.mockResolvedValueOnce({operationId:scope.operationId});expect(await readRecoverableInitialBuildGeneration(client,scope)).toBeNull();
 for(const invalid of [{...meta,initialCheckpointFence:undefined},{...meta,initialCheckpointFence:2},{...meta,initialHandoffStarted:"true"}]){
  runs.mockResolvedValueOnce([{status:"failed",completedAt:new Date(),meta:invalid}]);expect(await readRecoverableInitialBuildGeneration(client,scope)).toBeNull();
 }
});

it("explicit Stop fences only the original zero-head execution before its first checkpoint",async()=>{
 const executionId="12345678-1234-4234-8234-123456789abd",operationId=`zb:edit:${scope.buildProjectId}:${scope.operationId}`;
 const meta={kind:"zoe-agent-execution-v1",userId:scope.ownerId,operationId,sourceVersion:0,initialFunding:"paid",initialHandoffStarted:true,initialCheckpointFence:1};
 const cp=vi.fn().mockResolvedValue(null),change=vi.fn().mockResolvedValue({count:1}),read=vi.fn().mockResolvedValue({buildProjectId:scope.buildProjectId,status:"running",meta});
 const t={$queryRaw:vi.fn().mockResolvedValue([{id:scope.buildProjectId}]),buildRun:{findUnique:read,updateMany:change},codeProject:{findFirst:vi.fn().mockResolvedValue({creationRequestKey:identity.creationKey})},zoeBuildAgentCheckpoint:{findFirst:cp}};
 const client={$transaction:async(fn:(value:typeof t)=>Promise<unknown>)=>fn(t)} as unknown as PrismaClient;
 const input={client,userId:scope.ownerId,buildProjectId:scope.buildProjectId,executionId};
 expect(await stopZoeAgentExecution(input)).toBe("stopped");
 expect(change).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({status:"canceled",errorCode:"AGENT_EXECUTION_STOP_REQUESTED"})}));
 cp.mockResolvedValueOnce({operationId});expect(await stopZoeAgentExecution(input)).toBe("stopping");expect(change).toHaveBeenLastCalledWith(expect.objectContaining({data:{errorCode:"AGENT_EXECUTION_STOP_REQUESTED"}}));
 read.mockResolvedValueOnce({buildProjectId:scope.buildProjectId,status:"running",meta:{...meta,initialCheckpointFence:undefined}});expect(await stopZoeAgentExecution(input)).toBe("stopping");
});
