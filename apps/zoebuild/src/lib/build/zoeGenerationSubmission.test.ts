import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {PrismaClient,Prisma} from "@zoeskoul/db";
import {enqueueZoeGenerationSubmission,prepareGenerationSubmission} from "./zoeGenerationSubmission";
import {consumeGenerationSubmission,GENERATION_SUBMISSION_KIND} from "./zoeGenerationSubmissionJournal";
import {openGenerationGrant,sealGenerationGrant} from "./zoeDurableGenerationGrant";
import {claimZoeAgentExecution} from "./zoeAgentExecution";
import {initialRetryBody} from "./initialBuildGenerationAuthority";
const operationUuid="12345678-1234-4234-8234-123456789abc",clientTurnId="12345678-1234-4234-8234-123456789abd";
const input={userId:"owner",projectId:"project",operationUuid,clientTurnId,sourceVersion:5,sessionHash:"a".repeat(64),funding:"paid" as const,body:{prompt:" build a shop ",baseVersion:5,conversation:[],autoContinue:false}};
const key=Buffer.alloc(32,7);
beforeEach(()=>{vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V1",key.toString("base64"));vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V2",undefined);vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V3",undefined);vi.stubEnv("ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID","v1");});
afterEach(()=>vi.unstubAllEnvs());
function fixture(){
 const rows=new Map<string,Record<string,unknown>>();
 const chat=vi.fn(async()=>({count:1}));
 const create=vi.fn(async({data}:{data:Record<string,unknown>})=>{rows.set(String(data.id),data);return data;});
 const tx={$queryRaw:vi.fn(async():Promise<Array<{currentVersion:number;meta:unknown}>>=>[{currentVersion:5,meta:{activeHistoryVersion:2,activeHistorySourceVersion:5}}]),$executeRaw:vi.fn(async()=>1),buildRun:{findUnique:vi.fn(async({where}:{where:{id:string}})=>rows.get(where.id)??null),findFirst:vi.fn(async():Promise<{id:string}|null>=>null),create},zoeBuildChatMessage:{createMany:chat,findUnique:vi.fn(async()=>({role:"user",text:"build a shop",savedVersion:2}))}};
 const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 return {rows,tx,client,chat,create};
}
describe("durable saved-source submission",()=>{
 it("forces continuation independently of the optional save decision",()=>{const p=prepareGenerationSubmission(input,1000);expect(p.grant.body).toMatchObject({prompt:"build a shop",autoContinue:true,autoApplyVerified:false});expect(prepareGenerationSubmission({...input,body:{...input.body,autoApplyVerified:true}},1000).grant.body.autoApplyVerified).toBe(true);});
 it("rejects stale input shape, zero-head creation, special commands and unknown fields",()=>{for(const bad of [{...input,sourceVersion:0},{...input,operationUuid:"bad"},{...input,body:{...input.body,baseVersion:4}},{...input,body:{...input.body,providerRecovery:{}}},{...input,body:{...input.body,conversation:[42]}},{...input,body:{...input.body,autoApplyVerified:"true"}}])expect(()=>prepareGenerationSubmission(bad)).toThrow("GENERATION_SUBMISSION_INVALID");});
 it("uses the same logical identity on retry and separates owners and projects",()=>{const p=prepareGenerationSubmission(input,1000);expect(prepareGenerationSubmission(input,2000).scope).toEqual(p.scope);expect(prepareGenerationSubmission({...input,userId:"other"}).scope.rowId).not.toBe(p.scope.rowId);expect(prepareGenerationSubmission({...input,projectId:"other"}).scope.rowId).not.toBe(p.scope.rowId);});
 it("commits a private queue grant and chat turn, returns only a safe receipt",async()=>{const f=fixture();const receipt=await enqueueZoeGenerationSubmission(f.client,input);expect(receipt).toEqual({executionId:operationUuid,submissionStatus:"queued"});const p=prepareGenerationSubmission(input);const row=f.rows.get(p.scope.rowId)!;expect(row).toMatchObject({operation:"generate",provider:GENERATION_SUBMISSION_KIND,status:"queued"});const m=row.meta as Record<string,unknown>;expect(JSON.stringify(m)).not.toContain(input.sessionHash);expect(JSON.stringify(m)).not.toContain("build a shop");expect(openGenerationGrant(p.scope,m.continuationGrant,{activeKeyId:"v1",keys:{v1:key}}).body).toEqual(p.grant.body);expect(f.chat).toHaveBeenCalledWith({data:[expect.objectContaining({savedVersion:2,clientTurnId,role:"user",text:"build a shop"})],skipDuplicates:true});});
 it("retries exact receipt without a duplicate row or turn and rejects conflicting replay",async()=>{const f=fixture();const receipt=await enqueueZoeGenerationSubmission(f.client,input);expect(await enqueueZoeGenerationSubmission(f.client,input)).toEqual(receipt);expect(f.create).toHaveBeenCalledOnce();expect(f.chat).toHaveBeenCalledOnce();await expect(enqueueZoeGenerationSubmission(f.client,{...input,body:{...input.body,prompt:"different"}})).rejects.toThrow("GENERATION_SUBMISSION_CONFLICT");});
 it("rejects missing owner and changed revision without writes",async()=>{for(const rows of [[],[{currentVersion:6,meta:{}}]]){const f=fixture();f.tx.$queryRaw.mockResolvedValueOnce(rows);await expect(enqueueZoeGenerationSubmission(f.client,input)).rejects.toThrow("GENERATION_SUBMISSION_STALE");expect(f.create).not.toHaveBeenCalled();expect(f.chat).not.toHaveBeenCalled();}});
 it("rejects pre-admission Stop, active runs and conflicting chat before queue creation",async()=>{const stopped=fixture();stopped.rows.set(operationUuid,{status:"canceled"});await expect(enqueueZoeGenerationSubmission(stopped.client,input)).rejects.toThrow("GENERATION_SUBMISSION_STOPPED");const active=fixture();active.tx.buildRun.findFirst.mockImplementationOnce(async()=>({id:"active"}));await expect(enqueueZoeGenerationSubmission(active.client,input)).rejects.toThrow("GENERATION_SUBMISSION_ACTIVE");const conflicting=fixture();conflicting.chat.mockResolvedValueOnce({count:0});conflicting.tx.zoeBuildChatMessage.findUnique.mockResolvedValueOnce({role:"assistant",text:"build a shop",savedVersion:2});await expect(enqueueZoeGenerationSubmission(conflicting.client,input)).rejects.toThrow("GENERATION_SUBMISSION_CONFLICT");for(const f of [stopped,active,conflicting])expect(f.create).not.toHaveBeenCalled();});
 it("consumes only the exact queue identity and requires one affected row",async()=>{const f=fixture();const {scope}=prepareGenerationSubmission(input);const tx=f.tx as unknown as Prisma.TransactionClient;expect(await consumeGenerationSubmission(tx,{...scope,rowId:"other"})).toBe(false);expect(f.tx.$executeRaw).not.toHaveBeenCalled();expect(await consumeGenerationSubmission(tx,scope)).toBe(true);f.tx.$executeRaw.mockResolvedValueOnce(0);expect(await consumeGenerationSubmission(tx,scope)).toBe(false);});
});

/** Exercise the actual claim path with a provider-aware serialized transaction
 * fixture. The real PostgreSQL concurrency acceptance is separate. */
it("fences direct claims and atomically consumes one saved-source submission",async()=>{
 const {scope,grant}=prepareGenerationSubmission(input);
 const sealed=sealGenerationGrant({...scope,rowId:operationUuid},grant);
 const ownership={projectId:scope.projectId,check:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
 let queued=true,active=false,fail=false,tail=Promise.resolve();
 const t={$queryRaw:vi.fn(async()=>[{id:scope.projectId}]),
   $executeRaw:vi.fn(async(_sql:TemplateStringsArray,...values:unknown[])=>{
     expect(values).toEqual([scope.rowId,scope.projectId,GENERATION_SUBMISSION_KIND,GENERATION_SUBMISSION_KIND,scope.userId,scope.operationId,String(scope.sourceVersion)]);
     if(!queued)return 0;queued=false;return 1;
   }),buildRun:{findUnique:vi.fn(async()=>null),
     findFirst:vi.fn(async({where}:{where:{operation:string;provider?:string;status?:string}})=>{
       if(where.operation==="ai_edit"&&where.status==="running")return active?{id:operationUuid}:null;
       if(where.operation==="generate"&&where.provider===GENERATION_SUBMISSION_KIND&&where.status==="queued")return queued?{id:scope.rowId}:null;
       return null;
     }),create:vi.fn(async()=>{if(fail)throw Error("insert failed");active=true;return {id:operationUuid};})}};
 const client={$transaction(fn:(value:typeof t)=>Promise<unknown>){
   const work=tail.then(async()=>{const prior=[queued,active];try{return await fn(t);}catch(e){[queued,active]=prior as [boolean,boolean];throw e;}});
   tail=work.then(()=>{},()=>{});return work;
 }} as unknown as PrismaClient;
 const args={client,userId:scope.userId,buildProjectId:scope.projectId,executionId:operationUuid,sourceVersion:scope.sourceVersion,operationId:scope.operationId,continuationRequested:true,supervisorOwned:true,ownership,continuationGrant:sealed,queueOf:scope.rowId};
 await expect(claimZoeAgentExecution({...args,queueOf:undefined})).rejects.toMatchObject({code:"AGENT_EXECUTION_ACTIVE"});
 await expect(claimZoeAgentExecution({...args,queueOf:"wrong"})).rejects.toMatchObject({code:"AGENT_EXECUTION_SCOPE_CHANGED"});
 await expect(claimZoeAgentExecution({...args,supervisorOwned:false})).rejects.toMatchObject({code:"AGENT_EXECUTION_SCOPE_CHANGED"});
 expect(t.$executeRaw).not.toHaveBeenCalled();expect(t.buildRun.create).not.toHaveBeenCalled();
 fail=true;await expect(claimZoeAgentExecution(args)).rejects.toThrow("insert failed");
 expect(queued).toBe(true);expect(active).toBe(false);fail=false;
 const results=await Promise.allSettled([claimZoeAgentExecution(args),claimZoeAgentExecution(args)]);
 expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
 expect(queued).toBe(false);expect(active).toBe(true);
});

it("queues an explicitly bounded saved-revision repair through the existing edit grant",async()=>{
 const repair={...input,body:{...input.body,savedRepair:{savedVersion:5,paths:["src/routes/index.tsx","src/components/Card.tsx"]}}};
 const p=prepareGenerationSubmission(repair);expect(p.grant.route).toBe("edit");expect(p.grant.body).toMatchObject({savedRepair:{savedVersion:5,paths:["src/components/Card.tsx","src/routes/index.tsx"]},autoContinue:true,autoApplyVerified:false});
 const f=fixture();
 f.tx.$queryRaw.mockResolvedValueOnce([{currentVersion:5,meta:{}}]);
 f.tx.$queryRaw.mockResolvedValueOnce([{meta:{},outcome:{format:1,sourceVersion:5,chatReceiptStored:true,repairProvenance:{previousSavedVersion:4,paths:["src/components/Card.tsx","src/routes/index.tsx"],repairClosed:false}}}] as unknown as Awaited<ReturnType<typeof f.tx.$queryRaw>>);
 await enqueueZoeGenerationSubmission(f.client,repair);const row=f.rows.get(p.scope.rowId)!;expect(openGenerationGrant(p.scope,(row.meta as Record<string,unknown>).continuationGrant,{activeKeyId:"v1",keys:{v1:key}})).toMatchObject({route:"edit",body:p.grant.body});
 await expect(enqueueZoeGenerationSubmission(f.client,{...repair,body:{...repair.body,savedRepair:{savedVersion:5,paths:["src/routes/index.tsx"]}}})).rejects.toThrow("GENERATION_SUBMISSION_CONFLICT");
});
it("rejects stale repair revision and prohibited source targets before journal writes",async()=>{
 const f=fixture();await expect(enqueueZoeGenerationSubmission(f.client,{...input,body:{...input.body,savedRepair:{savedVersion:1,paths:["src/routes/index.tsx"]}}})).rejects.toThrow("GENERATION_SUBMISSION_STALE");
 for(const path of ["package.json","src/../package.json","src/.env","src/components/../Card.tsx"])expect(()=>prepareGenerationSubmission({...input,body:{...input.body,savedRepair:{savedVersion:2,paths:[path]}}})).toThrow("GENERATION_SUBMISSION_INVALID");
 expect(f.create).not.toHaveBeenCalled();expect(f.chat).not.toHaveBeenCalled();
});

it("refuses missing, closed or widened saved-repair provenance before writes",async()=>{
 const paths=["src/routes/index.tsx"];
 for(const provenance of [null,{previousSavedVersion:4,paths,repairClosed:true},{previousSavedVersion:4,paths:["src/Other.tsx"],repairClosed:false}]){
  const f=fixture();f.tx.$queryRaw.mockResolvedValueOnce([{currentVersion:5,meta:{}}]);
  f.tx.$queryRaw.mockResolvedValueOnce((provenance?[{meta:{},outcome:{format:1,sourceVersion:5,chatReceiptStored:true,repairProvenance:provenance}}]:[]) as unknown as Awaited<ReturnType<typeof f.tx.$queryRaw>>);
  await expect(enqueueZoeGenerationSubmission(f.client,{...input,body:{...input.body,savedRepair:{savedVersion:5,paths}}})).rejects.toThrow("GENERATION_SUBMISSION_STALE");
  expect(f.chat).not.toHaveBeenCalled();expect(f.create).not.toHaveBeenCalled();
 }
});


it("admits an initial build follow-up and preserves its frozen context without replacing the homepage receipt",async()=>{
 const first={...input,sourceVersion:0,clientTurnId:operationUuid,funding:"free_generation" as const,body:{prompt:"Build an inventory app",baseVersion:0,conversation:['hello','What would you like to build?'],previousInstructions:["hello"],autoApplyVerified:false}};
 const f=fixture();
 const initial=prepareGenerationSubmission(first);
 const oldKey="zb:initial:v1:12345678-1234-4234-8234-123456789abe";
 const tx={...f.tx,$queryRaw:vi.fn(async()=>[{currentVersion:0,meta:{}}]),codeProject:{findFirst:vi.fn(async()=>({creationRequestKey:oldKey}))},buildRun:{...f.tx.buildRun,findMany:vi.fn(async()=>[])}};
 const client={$transaction:async(fn:(v:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 expect(initial.grant.body).toMatchObject({initialGeneration:true,autoContinue:true,autoApplyVerified:true});
 expect(await enqueueZoeGenerationSubmission(client,first)).toEqual({executionId:operationUuid,submissionStatus:"queued"});
 const row=f.rows.get(initial.scope.rowId)!;expect(row.provider).toBe("zoebuild-initial-generation-v1");
 const m=row.meta as Record<string,unknown>;expect(openGenerationGrant(initial.scope,m.retryContextGrant,{activeKeyId:"v1",keys:{v1:key}}).body).toEqual(initial.grant.body);
 const retryScope={ownerId:first.userId,buildProjectId:first.projectId,operationId:first.operationUuid};
 const request={operationId:first.operationUuid,prompt:first.body.prompt};
 expect(initialRetryBody(retryScope,request,m,"free_generation")).toEqual(initial.grant.body);
 expect(()=>initialRetryBody(retryScope,request,m,"paid")).toThrow("INITIAL_RETRY_CONTEXT_INVALID");
 expect(()=>initialRetryBody(retryScope,{...request,prompt:"Changed request"},m,"free_generation")).toThrow("INITIAL_RETRY_CONTEXT_INVALID");
 expect(initialRetryBody(retryScope,request,{},"free_generation")).toMatchObject({conversation:[],previousInstructions:[],autoApplyVerified:true,initialGeneration:true});
 expect(await enqueueZoeGenerationSubmission(client,first)).toEqual({executionId:operationUuid,submissionStatus:"queued"});
 expect(f.create).toHaveBeenCalledOnce();expect(f.chat).toHaveBeenCalledOnce();
 await expect(enqueueZoeGenerationSubmission(client,{...first,body:{...first.body,prompt:"different"}})).rejects.toThrow("GENERATION_SUBMISSION_CONFLICT");
 expect(()=>prepareGenerationSubmission({...first,clientTurnId})).toThrow("GENERATION_SUBMISSION_INVALID");
});
