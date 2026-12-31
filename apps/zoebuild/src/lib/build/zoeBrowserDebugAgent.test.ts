import {describe,expect,it,vi} from "vitest";
import {buildZoeBrowserDebugRequest,createZoeBrowserDebugAgent,parseZoeBrowserDebugAction} from "../../../../zoeai/src/browserAgent";
import type {BrowserDebugCommand,BrowserDebugObservation,BrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
const identity={attemptId:"8e113822-8d72-4d62-a3af-000000000000",snapshotSha256:"a".repeat(64),executionId:"synthetic-test"};
const checks:BrowserFunctionalChecks=[{op:"navigate",path:"/purchasing"},{op:"assert-text",text:"Purchasing"}];
const obs=(sequence:number,outcome:BrowserDebugObservation["outcome"]):BrowserDebugObservation=>({kind:"debug-observation",sequence,outcome,state:{route:"/",cookieCount:0,pendingRpc:0,rpcResponses:0,postSuccess:0,postFailure:0,lastRpcStatus:0},diagnostics:[],text:"Synthetic page",accessibility:"button Create",jpeg:null,viewport:{width:1280,height:720}});
const action=(command:unknown)=>JSON.stringify({commandJson:JSON.stringify(command)});
function fixture(commands:readonly BrowserDebugCommand[],overrides:Partial<Parameters<typeof createZoeBrowserDebugAgent>[0]>={}){
 const events:string[]=[];
 const generate=vi.fn(async(_request:unknown,ordinal:number)=>{events.push(`generate:${ordinal}`);return {text:action(commands[ordinal-77])};});
 const agent=createZoeBrowserDebugAgent({identity,checks,userRequest:"Test purchasing",assertSyntheticAdmission:async()=>{events.push("admit")},claim:async a=>{events.push(`claim:${a.sequence}`);return {ordinal:77+a.sequence,sequence:a.sequence,requestSha256:a.requestSha256};},generate,recordSelection:async a=>{events.push(`selection:${a.claim.sequence}`);},recordOutcome:async a=>{events.push(`outcome:${a.sequence}:${a.outcome}`);},onActivity:a=>events.push(`activity:${a.sequence}:${a.state}`),...overrides});
 return {agent,events,generate};
}
describe("Zoé synthetic browser command callback",()=>{
 it("journals commands and actual outcomes at the original metered ordinals",async()=>{
  const f=fixture([{op:"navigate",path:"/purchasing"},{op:"fill",label:"Supplier name",value:"Synthetic Supplier"},{op:"close"}]);
  expect(await f.agent.nextCommand(obs(0,"ready"))).toEqual({op:"navigate",path:"/purchasing"});
  expect(await f.agent.nextCommand(obs(1,"ok"))).toMatchObject({op:"fill"});
  expect(await f.agent.nextCommand(obs(2,"action-failed"))).toEqual({op:"close"});
  await f.agent.confirmClosed();expect(f.generate).toHaveBeenCalledTimes(3);
  expect(f.events.indexOf("claim:0")).toBeLessThan(f.events.indexOf("generate:77"));
  expect(f.events.indexOf("selection:0")).toBeLessThan(f.events.indexOf("activity:0:running"));
  expect(f.events).toContain("outcome:1:action-failed");expect(f.events).toContain("outcome:2:closed");
  await expect(f.agent.nextCommand(obs(3,"ok"))).rejects.toThrow();
 });
 it("closes an unchanged snapshot with a durable selection and no additional paid call",async()=>{
  const f=fixture([{op:"snapshot"}]);
  expect(await f.agent.nextCommand(obs(0,"ready"))).toEqual({op:"snapshot"});
  expect(await f.agent.nextCommand(obs(1,"ok"))).toEqual({op:"close"});
  expect(f.generate).toHaveBeenCalledOnce();expect(f.events).toContain("selection:1");
  await f.agent.confirmClosed();expect(f.events).toContain("outcome:1:closed");
 });
 it("continues when a snapshot reveals changed evidence or a pending request",async()=>{
  for(const observation of [{...obs(1,"ok"),text:"Changed page"},{...obs(1,"ok"),state:{...obs(1,"ok").state,pendingRpc:1}}]){
   const f=fixture([{op:"snapshot"},{op:"click",role:"button",name:"Create"}]);
   await f.agent.nextCommand(obs(0,"ready"));
   expect(await f.agent.nextCommand(observation)).toMatchObject({op:"click"});expect(f.generate).toHaveBeenCalledTimes(2);
  }
 });
 it("does not repeat a click in unchanged visible state just because the HTTP counters increased",async()=>{
  const click={op:"click",role:"button",name:"Create"} as const;
  const f=fixture([click,click]);
  expect(await f.agent.nextCommand(obs(0,"ready"))).toEqual(click);
  const next={...obs(1,"ok"),state:{...obs(1,"ok").state,postSuccess:1,rpcResponses:1}};
  expect(await f.agent.nextCommand(next)).toEqual({op:"close"});
  expect(f.generate).toHaveBeenCalledTimes(2);await f.agent.confirmClosed();
 });
 it("allows the same click after visible progress",async()=>{
  const click={op:"click",role:"button",name:"Create"} as const;
  const f=fixture([click,click]);await f.agent.nextCommand(obs(0,"ready"));
  expect(await f.agent.nextCommand({...obs(1,"ok"),text:"New result"})).toEqual(click);
 });
 it("denies stale observations and denied synthetic admission before spending",async()=>{
  let f=fixture([{op:"close"}]);await expect(f.agent.nextCommand(obs(1,"ready"))).rejects.toThrow();expect(f.generate).not.toHaveBeenCalled();
  f=fixture([{op:"close"}],{assertSyntheticAdmission:async()=>{throw Error("denied");}});await expect(f.agent.nextCommand(obs(0,"ready"))).rejects.toThrow();expect(f.generate).not.toHaveBeenCalled();
 });
 it("never releases an unadmitted route or retries a consumed ambiguous command",async()=>{
  const f=fixture([{op:"navigate",path:"/private"}]);await expect(f.agent.nextCommand(obs(0,"ready"))).rejects.toThrow();
  expect(f.events).not.toContain("selection:0");await expect(f.agent.nextCommand(obs(0,"ready"))).rejects.toThrow();expect(f.generate).toHaveBeenCalledOnce();
 });
 it("requires durable selection before returning a command",async()=>{
  const f=fixture([{op:"click",role:"button",name:"Save"}],{recordSelection:async()=>{throw Error("journal unavailable");}});
  await expect(f.agent.nextCommand(obs(0,"ready"))).rejects.toThrow();await expect(f.agent.nextCommand(obs(0,"ready"))).rejects.toThrow();expect(f.generate).toHaveBeenCalledOnce();
 });
 it("denies a reused metered ordinal before a second paid call",async()=>{
  const f=fixture([{op:"navigate",path:"/purchasing"}],{claim:async a=>({ordinal:77,sequence:a.sequence,requestSha256:a.requestSha256})});
  await f.agent.nextCommand(obs(0,"ready"));
  await expect(f.agent.nextCommand(obs(1,"ok"))).rejects.toThrow();
  expect(f.generate).toHaveBeenCalledOnce();
 });
 it("does not confirm close before a selected close command or after a failed journal",async()=>{
  const f=fixture([{op:"navigate",path:"/purchasing"}]);
  await f.agent.nextCommand(obs(0,"ready"));
  await expect(f.agent.confirmClosed()).rejects.toThrow();
  const closing=fixture([{op:"close"}],{recordOutcome:async()=>{throw Error("journal unavailable");}});
  await closing.agent.nextCommand(obs(0,"ready"));
  await expect(closing.agent.confirmClosed()).rejects.toThrow();
  await expect(closing.agent.confirmClosed()).rejects.toThrow();
 });
 it("assigns the fourth command from the server observation and durable claim, without model sequence arithmetic",async()=>{
  const f=fixture([{op:"fill",label:"Name",value:"Synthetic"},{op:"fill",label:"Email",value:"test@example.test"},{op:"fill",label:"Password",value:"synthetic-only"},{op:"click",role:"button",name:"Create account"},{op:"close"}]);
  for(let i=0;i<3;i++)expect(await f.agent.nextCommand(obs(i,i===0?"ready":"ok"))).toMatchObject({op:"fill"});
  expect(await f.agent.nextCommand(obs(3,"ok"))).toEqual({op:"click",role:"button",name:"Create account"});
  expect(f.events).toContain("selection:3");expect(f.events).toContain("generate:80");
  expect(await f.agent.nextCommand(obs(4,"ok"))).toEqual({op:"close"});
  await f.agent.confirmClosed();expect(f.generate).toHaveBeenCalledTimes(5);
 });
 it("does not dispatch unpriced vision, arbitrary scripts or model-supplied sequence fields",()=>{
  expect(()=>parseZoeBrowserDebugAction(JSON.stringify({sequence:1,commandJson:JSON.stringify({op:"close"})}),checks)).toThrow();
  expect(()=>parseZoeBrowserDebugAction(action({op:"screenshot"}),checks)).toThrow();
  expect(()=>parseZoeBrowserDebugAction(action({op:"evaluate",code:"test"}),checks)).toThrow();
  const request=buildZoeBrowserDebugRequest({observation:obs(0,"ready"),checks,userRequest:"test"});
  expect(request.media).toBeUndefined();expect(request.maxOutputTokens).toBe(2048);
  expect(request.schemaName).toBe("zoe_browser_debug_action_v2");
  expect(request.responseJsonSchema).toEqual({type:"object",additionalProperties:false,required:["commandJson"],properties:{commandJson:{type:"string"}}});
 });
});
