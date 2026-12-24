import {describe,expect,it,vi} from "vitest";
import {continueZoeGeneration,readZoeGenerationPause,type ZoeGenerationReply} from "./zoeGenerationContinuation";
import {readZoeEditEventStream} from "./zoeEditEventStream";
import {mayAutoApplyVerifiedTanstackEdit} from "./zoeAutoApplyStyleEdit";
const pause=(nextStep:number,madeProgress=true):ZoeGenerationReply=>({ok:true,paused:{nextStep,stagedFiles:8,madeProgress,message:"Saved draft"}});
describe("bounded durable generation continuation",()=>{
  it("continues the authorized task across internal slices while durable progress remains monotonic",async()=>{
    const complete:ZoeGenerationReply={ok:true,clarification:"finished"};
    const resume=vi.fn().mockResolvedValueOnce(pause(48)).mockResolvedValueOnce(pause(60))
      .mockResolvedValueOnce(pause(72)).mockResolvedValueOnce(complete);
    const result=await continueZoeGeneration({initial:pause(36),enabled:true,afterStep:24,check:()=>{},onPause:()=>{},resume});
    expect(result).toEqual(complete);expect(resume).toHaveBeenCalledTimes(4);
  });
  it("pauses a continually changing existing draft at the automatic execution budget",async()=>{
    const resume=vi.fn().mockResolvedValueOnce(pause(24)).mockResolvedValueOnce(pause(36));
    const result=await continueZoeGeneration({initial:pause(12),enabled:true,afterStep:0,maxAutomaticResumes:2,check:()=>{},onPause:()=>{},resume});
    expect(resume).toHaveBeenCalledTimes(2);
    expect(result?.paused).toMatchObject({nextStep:36,stagedFiles:8,madeProgress:false});
    expect(result?.paused?.message).toContain("execution budget");
    const complete:ZoeGenerationReply={ok:true,clarification:"finished"};
    const explicitResume=vi.fn().mockResolvedValueOnce(complete);
    expect(await continueZoeGeneration({initial:pause(48),enabled:true,afterStep:36,maxAutomaticResumes:2,check:()=>{},onPause:()=>{},resume:explicitResume})).toEqual(complete);
  });
  it("does not dispatch for no progress, no opt-in, failed, missing or stale replies",async()=>{
    for(const [initial,enabled] of [[pause(36,false),true],[pause(36),false],[{ok:false},true],[null,true],[pause(24),true]] as const){
      const resume=vi.fn();expect(await continueZoeGeneration({initial,enabled,afterStep:24,check:()=>{},onPause:()=>{},resume})).toEqual(initial);expect(resume).not.toHaveBeenCalled();
    }
  });
  it("does not dispatch after editor scope changes",async()=>{
    const resume=vi.fn();await expect(continueZoeGeneration({initial:pause(36),enabled:true,afterStep:24,check:()=>{throw Error("stale")},onPause:()=>{},resume})).rejects.toThrow("stale");expect(resume).not.toHaveBeenCalled();
  });
  it("does not repeat an ambiguous failed response",async()=>{
    const resume=vi.fn().mockResolvedValue(null);expect(await continueZoeGeneration({initial:pause(36),enabled:true,afterStep:24,check:()=>{},onPause:()=>{},resume})).toBeNull();expect(resume).toHaveBeenCalledTimes(1);
  });
  it("validates a normal pause in the existing event stream",async()=>{
    const response=new Response(`event: paused\ndata: ${JSON.stringify(pause(36))}\n\n`);
    expect((await readZoeEditEventStream({response,onStatus:()=>{}})).paused).toEqual(pause(36).paused);
    expect(readZoeGenerationPause({...pause(36).paused,nextStep:-1})).toBeNull();
    expect(readZoeGenerationPause(pause(0,false).paused)).toEqual(pause(0,false).paused);
    expect(readZoeGenerationPause(pause(0,true).paused)).toBeNull();
  });
  it("delivers bounded commentary as display-only events and preserves the terminal pause",async()=>{
    const event=(name:string,data:unknown)=>`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
    const phases:string[]=[],updates:string[]=[];
    const response=new Response(event("status",{phase:"model_requested"})+
      event("commentary",{text:"I will implement the restaurant menu."})+
      event("commentary",{text:"x".repeat(801)})+event("commentary",{text:42})+
      event("commentary",{text:"  "})+event("reasoning",{delta:"Actual summary"})+
      event("status",{phase:"build_verification"})+event("paused",pause(36))+
      event("commentary",{text:"Late update"}));
    const result=await readZoeEditEventStream({response,
      onCommentary:text=>updates.push(text),onStatus:phase=>phases.push(phase)});
    expect(updates).toEqual(["I will implement the restaurant menu."]);
    expect(result).not.toHaveProperty("reasoningSummary");
    expect(phases).toEqual(["model_requested","build_verification"]);
    expect(result.paused).toEqual(pause(36).paused);
    expect(result.proposal).toBeNull();
  });
  it("never interprets commentary as a terminal proposal",async()=>{
    const response=new Response('event: commentary\ndata: {"text":"{\\"ok\\":true}"}\n\n');
    await expect(readZoeEditEventStream({response,onStatus:()=>{},onCommentary:()=>{}}))
      .rejects.toThrow("without a validated proposal");
  });
  it("allows eight verified files but refuses stale or unverified candidates",()=>{
    const input={enabled:true,fresh:true,stackId:"tanstack-start-v1",sourceVersion:2,chatSourceVersion:2,dirty:false,proposal:{baseVersion:2,edits:Array.from({length:8},(_,i)=>({path:`src/components/Widget${i}.tsx`,beforeSha256:"a".repeat(64),content:"export default function Widget(){return <div/>;}"})),buildVerification:{state:"passed" as const,browser:"smoke-passed" as const,sourceVersion:2,snapshotSha256:"b".repeat(64),artifactSha256:"c".repeat(64)}}};
    expect(mayAutoApplyVerifiedTanstackEdit(input)).toBe(true);
    expect(mayAutoApplyVerifiedTanstackEdit({...input,dirty:true})).toBe(false);
    expect(mayAutoApplyVerifiedTanstackEdit({...input,proposal:{...input.proposal,buildVerification:undefined}})).toBe(false);
  });
});
