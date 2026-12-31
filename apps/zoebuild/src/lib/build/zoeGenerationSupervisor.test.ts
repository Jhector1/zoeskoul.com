import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db/zoe-generation-ownership",()=>({acquireZoeGenerationOwnership:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/db/zoe-generation-authority",()=>({readGenerationAuthority:vi.fn()}));
vi.mock("./zoeAgentCheckpointStore",()=>({readOwnedZoeAgentCheckpoint:vi.fn()}));
vi.mock("./buildAccessSnapshot",()=>({loadBuildAccessSnapshot:vi.fn()}));
import {recoverDurableGeneration,recoveryProbeDelay,scanSupervisorRows,type GenerationSupervisorPort} from "./zoeGenerationSupervisor";
import type {GenerationGrant} from "./zoeDurableGenerationGrant";
import {prepareStandaloneVerificationRecovery,verificationRetryDraftDigest} from "./zoeVerificationRetryPolicy";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
type Row=Parameters<typeof recoverDurableGeneration>[0];
const uuid="12345678-1234-4234-8234-123456789abc",next="12345678-1234-4234-8234-123456789abd";
const row:Row={id:"queue",projectId:"project_1",userId:"owner",operationId:`zb:edit:project_1:${uuid}`,sourceVersion:0,currentVersion:0,archived:false,status:"queued",errorCode:null,meta:{continuationGrant:{fixture:true}}};
const grant:GenerationGrant={sessionHash:"a".repeat(64),funding:"paid",expiresAt:50000,recoveries:0,route:"intent",body:{prompt:"site",baseVersion:0,conversation:[],autoContinue:true,initialGeneration:true,autoApplyVerified:true}};
function fixture(initial:Row=row,overrides:Partial<GenerationSupervisorPort>={}){
 let current:Row|null=initial;const owner={projectId:row.projectId,check:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
 const dispatch=vi.fn<GenerationSupervisorPort["dispatch"]>(async()=>{current=null;return 200;});const disposition=vi.fn<GenerationSupervisorPort["disposition"]>(async()=>{});
 const port:GenerationSupervisorPort={ownership:async()=>owner,reload:async()=>current,open:()=>grant,authority:async()=>"ready",checkpoint:async()=>null,dispatch,disposition,now:()=>1000,uuid:()=>next,...overrides};return {port,owner,dispatch,disposition,setCurrent:(r:Row|null)=>{current=r;}};
}
describe("durable generation reconstruction",()=>{
 it("never restarts original intent when a saving epoch loses its checkpoint",async()=>{
   const saving={...row,id:uuid,status:"running" as const,meta:{continuationGrant:{fixture:true},progressStage:"saving"}};
   const f=fixture(saving);
   expect(await recoverDurableGeneration(saving,f.port)).toBe("paused");
   expect(f.dispatch).not.toHaveBeenCalled();
 });
 it("preserves pre-cutover grants even after their old browser deadline until explicit reauthorization",async()=>{
   const running={...row,id:uuid,status:"running" as const};
   const f=fixture(running,{open:()=>({...grant,expiresAt:999}),authority:async()=>"reauthorization_required"});
   expect(await recoverDurableGeneration(running,f.port)).toBe("deferred");
   expect(f.dispatch).not.toHaveBeenCalled();expect(f.disposition).not.toHaveBeenCalled();expect(f.owner.close).toHaveBeenCalledOnce();
 });
 it("parks the original connector request until authorized without burning a recovery probe",async()=>{const waiting={...row,id:uuid,status:"running" as const,meta:{continuationGrant:{fixture:true},connectorHandoff:{requirements:[{connectorId:"catalog",capabilities:[],resourceHint:null}],imageRequired:false,pagePath:null}}};const ready=vi.fn(async()=>false);const f=fixture(waiting,{connectorsReady:ready});expect(await recoverDurableGeneration(waiting,f.port)).toBe("deferred");expect(f.dispatch).not.toHaveBeenCalled();expect(f.disposition).not.toHaveBeenCalled();ready.mockResolvedValue(true);expect(await recoverDurableGeneration(waiting,f.port)).toBe("recovered");expect(f.dispatch).toHaveBeenCalledWith(expect.objectContaining({priorRunning:true,route:"intent",body:grant.body,executionId:next}));});
 it("does not dispatch a stopped or expired waiting connector request",async()=>{const waiting={...row,id:uuid,status:"running" as const,meta:{continuationGrant:{fixture:true},connectorHandoff:{requirements:[{connectorId:"catalog",capabilities:[],resourceHint:null}],imageRequired:false,pagePath:null}}};for(const [r,p] of [[{...waiting,errorCode:"AGENT_EXECUTION_STOP_REQUESTED"},{}],[waiting,{open:()=>({...grant,expiresAt:999})}]] as Array<[Row,Partial<GenerationSupervisorPort>]>){const ready=vi.fn(async()=>true);const f=fixture(r,{connectorsReady:ready,...p});expect(await recoverDurableGeneration(r,f.port)).toBe("paused");expect(ready).not.toHaveBeenCalled();expect(f.dispatch).not.toHaveBeenCalled();}});
 it("dispatches a retained saved revision connector handoff",async()=>{const waiting={...row,id:uuid,status:"running" as const,sourceVersion:3,currentVersion:3,meta:{continuationGrant:{fixture:true},connectorHandoff:{requirements:[{connectorId:"catalog",capabilities:[],resourceHint:null},{connectorId:"billing",capabilities:[],resourceHint:null}],imageRequired:true,pagePath:null}}};const ready=vi.fn(async()=>true);const g={...grant,body:{prompt:"edit",baseVersion:3,conversation:[],autoContinue:true}};const f=fixture(waiting,{connectorsReady:ready,open:()=>g});expect(await recoverDurableGeneration(waiting,f.port)).toBe("recovered");expect(ready).toHaveBeenCalledWith(expect.objectContaining({sourceVersion:3}),expect.objectContaining({requirements:expect.arrayContaining([expect.objectContaining({connectorId:"catalog"}),expect.objectContaining({connectorId:"billing"})])}));expect(f.dispatch).toHaveBeenCalledWith(expect.objectContaining({route:"intent",body:g.body}));});
 it("launches a queued homepage task without an editor request",async()=>{const f=fixture();expect(await recoverDurableGeneration(row,f.port)).toBe("recovered");expect(f.dispatch).toHaveBeenCalledWith(expect.objectContaining({route:"intent",executionId:uuid,priorRunning:false,body:grant.body}));expect(f.owner.close).toHaveBeenCalledOnce();});
 it("uses the exact new initial queue epoch and rejects malformed epochs",async()=>{const retry={...row,meta:{continuationGrant:{fixture:true},queueExecutionId:next}};const f=fixture(retry);expect(await recoverDurableGeneration(retry,f.port)).toBe("recovered");expect(f.dispatch).toHaveBeenCalledWith(expect.objectContaining({executionId:next,body:grant.body}));const invalid={...retry,meta:{...retry.meta,queueExecutionId:"bad"}};const g=fixture(invalid);expect(await recoverDurableGeneration(invalid,g.port)).toBe("paused");expect(g.dispatch).not.toHaveBeenCalled();});
 it("does not steal a live owner",async()=>{const f=fixture(row,{ownership:async()=>null});expect(await recoverDurableGeneration(row,f.port)).toBe("busy");expect(f.dispatch).not.toHaveBeenCalled();});
 it("resumes the exact checkpoint rather than repeating intent",async()=>{const running={...row,id:uuid,status:"running" as const};type Checkpoint=Awaited<ReturnType<GenerationSupervisorPort["checkpoint"]>>;const f=fixture(running,{checkpoint:async()=>({sourceVersion:0,draft:{funding:"paid"}} as Checkpoint)});expect(await recoverDurableGeneration(running,f.port)).toBe("recovered");expect(f.dispatch).toHaveBeenCalledWith(expect.objectContaining({priorRunning:true,executionId:next,route:"edit",body:{resumeCheckpoint:true,baseVersion:0,autoContinue:true,autoApplyVerified:true}}));});
 it("reconstructs a ready proposal on an existing revision without widening the original save grant",async()=>{
  const running={...row,id:uuid,status:"running" as const,sourceVersion:3,currentVersion:3};
  const state:ZoeAgentCheckpointState={phase:"proposal-ready",nextStep:4,stagedEdits:[{path:"src/styles.css",content:".row { display: grid }",create:false}],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0,proposalSummary:"Style"};
  const g:GenerationGrant={...grant,body:{prompt:"edit",baseVersion:3,conversation:[],autoContinue:true}};
  type Checkpoint=Awaited<ReturnType<GenerationSupervisorPort["checkpoint"]>>;
  const f=fixture(running,{open:()=>g,checkpoint:async()=>({sourceVersion:3,draft:{funding:"paid",state}} as Checkpoint)});
  expect(await recoverDurableGeneration(running,f.port)).toBe("recovered");
  expect(f.dispatch).toHaveBeenCalledWith(expect.objectContaining({priorRunning:true,executionId:next,route:"edit",body:{resumeCheckpoint:true,baseVersion:3,autoContinue:true}}));
  expect(f.dispatch.mock.calls[0]![0].body).not.toHaveProperty("autoApplyVerified");
 });
 it("reconstructs an exact prepared standalone verification-only task without redispatching intent",async()=>{
  const state:ZoeAgentCheckpointState={phase:"verification-pending",nextStep:14,stagedEdits:[{path:"src/styles.css",content:".row { display: grid }",create:false}],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0,proposalSummary:"Style"};
  const prepared=prepareStandaloneVerificationRecovery(state)!;
  const running={...row,id:uuid,status:"running" as const,sourceVersion:1,currentVersion:1,meta:{continuationGrant:{fixture:true},progressStage:"recovering-verification",recoveryNextAt:900}};
  const body={resumeCheckpoint:true,baseVersion:1,autoContinue:true,autoApplyVerified:true,verificationOnly:true,verificationDraftSha256:verificationRetryDraftDigest(state)};
  const g={...grant,route:"edit" as const,body};
  type Checkpoint=Awaited<ReturnType<GenerationSupervisorPort["checkpoint"]>>;
  const checkpoint=async()=>({sourceVersion:1,draft:{funding:"paid",state:prepared}} as Checkpoint);
  const f=fixture(running,{open:()=>g,checkpoint});expect(await recoverDurableGeneration(running,f.port)).toBe("recovered");
  expect(f.dispatch).toHaveBeenCalledWith(expect.objectContaining({route:"edit",priorRunning:true,body}));
  const stale=fixture(running,{open:()=>({...g,body:{...body,verificationDraftSha256:"b".repeat(64)}}),checkpoint});
  expect(await recoverDurableGeneration(running,stale.port)).toBe("paused");expect(stale.dispatch).not.toHaveBeenCalled();
 });
 it("denies Stop, stale source, archive, expiry, revoked authority and exhausted reconstruction",async()=>{for(const [r,p] of [[{...row,errorCode:"AGENT_EXECUTION_STOP_REQUESTED"},{}],[{...row,currentVersion:1},{}],[{...row,archived:true},{}],[row,{open:()=>({...grant,expiresAt:999})}],[row,{authority:async()=>"revoked"}],[{...row,status:"running",id:uuid},{open:()=>({...grant,recoveries:5})}]] as Array<[Row,Partial<GenerationSupervisorPort>]>){const f=fixture(r,p);expect(await recoverDurableGeneration(r,f.port)).toBe("paused");expect(f.dispatch).not.toHaveBeenCalled();expect(f.disposition).toHaveBeenCalledOnce();}});
 it("backs off temporary authority outages or pre-admission transport errors",async()=>{for(const o of [{authority:async()=>"unavailable" as const},{dispatch:async()=>503},{dispatch:async()=>{throw Error("lost");}}]){const f=fixture(row,o);expect(await recoverDurableGeneration(row,f.port)).toBe("deferred");expect(f.disposition).toHaveBeenCalledWith(row,f.owner,"retry");}expect(recoveryProbeDelay(1)).toBe(15000);expect(recoveryProbeDelay(100)).toBe(900000);});
 it("does not retire a successor when response is lost after admission",async()=>{const f=fixture();const p={...f.port,dispatch:async()=>{f.setCurrent(null);throw Error("lost response");}};expect(await recoverDurableGeneration(row,p)).toBe("recovered");expect(f.disposition).not.toHaveBeenCalled();});
 it("rejects wrong funding or missing required checkpoint",async()=>{const f=fixture(row,{checkpoint:async()=>({sourceVersion:0,draft:{funding:"free_generation"}} as Awaited<ReturnType<GenerationSupervisorPort["checkpoint"]>>)});expect(await recoverDurableGeneration(row,f.port)).toBe("paused");expect(f.dispatch).not.toHaveBeenCalled();const g=fixture(row,{open:()=>({...grant,route:"edit",body:{resumeCheckpoint:true,baseVersion:0,autoContinue:true}})});expect(await recoverDurableGeneration(row,g.port)).toBe("paused");});
});

it("merges expired copied verification into the same bounded project scheduler",async()=>{
 const sql:string[]=[];
 const generation=Array.from({length:24},(_,i)=>({...row,id:`a${String(i).padStart(2,"0")}`}));
 const runtime={id:"runtime:abc",projectId:"p",meta:null,expiredCopiedRuntime:true};
 const client={$queryRaw:async(parts:TemplateStringsArray)=>{const text=parts.join("?");sql.push(text);return text.includes('"expiredCopiedRuntime"')?[runtime]:generation;}} as unknown as Parameters<typeof scanSupervisorRows>[0];
 expect(await scanSupervisorRows(client,"")).toEqual(generation);
 generation.splice(0,23);
 expect(await scanSupervisorRows(client,"a22")).toEqual([...generation,runtime]);
 expect(sql[1]).toContain("existingDataVerification");expect(sql[1]).toContain("clock_timestamp()");expect(sql[1]).toContain("NOT EXISTS");
});
