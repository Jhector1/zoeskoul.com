import {describe,it} from "vitest";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {emptyMaintenanceObservation,maintenancePresentation,observeMaintenanceStatus,readMaintenanceStatus,type MaintenanceObservation} from "./zoeBuildMaintenanceStatus";
const now=Date.parse("2026-12-16T23:00:00Z");
const a="a".repeat(16),b="b".repeat(16);
const status=(phase:string,updatedAt=now,updateId=a)=>({schema:1,updateId,phase,updatedAt:new Date(updatedAt).toISOString()});
const decode=(phase:string,updatedAt=now,updateId=a)=>readMaintenanceStatus(status(phase,updatedAt,updateId),now)!;
const flush=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
function fixture(){
 let id=0;const timers=new Map<number,{fn:()=>void;ms:number}>();const states:MaintenanceObservation[]=[];const replies:((r:Response)=>void)[]=[];const requests:{url:string;init?:RequestInit}[]=[];
 const clock={now:()=>now,random:()=>0.5,schedule:(fn:()=>void,ms:number)=>{timers.set(++id,{fn,ms});return id as unknown as ReturnType<typeof setTimeout>;},cancel:(timer:ReturnType<typeof setTimeout>)=>{timers.delete(timer as unknown as number);}};
 const request:typeof fetch=(input,init)=>{requests.push({url:String(input),init});return new Promise(resolve=>replies.push(resolve));};
 const stop=observeMaintenanceStatus("https://zoeskoul.com",v=>states.push(v),request,clock);
 const run=()=>{assert.equal(timers.size,1);const [key,t]=[...timers][0];timers.delete(key);t.fn();return t.ms;};
 const respond=async(value:unknown,code=200)=>{replies.shift()!({ok:code===200,json:async()=>value} as Response);await flush();};
 return {states,requests,timers,stop,run,respond};
}
describe("global maintenance status",()=>{
 it("uses one root provider and the independent read-only projection",()=>{
  const root=readFileSync(resolve(__dirname,"../../app/layout.tsx"),"utf8");
  const providers=readFileSync(resolve(__dirname,"../../app/providers.tsx"),"utf8");
  const component=readFileSync(resolve(__dirname,"ZoeBuildMaintenance.tsx"),"utf8");
  assert.match(root,/<Providers[\s\S]*?<ZoeBuildHeader[\s\S]*?\{children\}[\s\S]*?<\/Providers>/);
  assert.equal((providers.match(/<ZoeBuildMaintenanceProvider\b/g)||[]).length,1);
  assert.match(providers,/<ZoeBuildMaintenanceProvider apiOrigin=\{props.apiOrigin\}>\{props.children\}/);
  assert.match(component,/<MaintenanceContext.Provider value=\{pause\}>\s*\{children\}/);
  assert.doesNotMatch(component,/location\.(reload|replace|assign)|router\.(refresh|replace|push)/);
 });
 it("validates identity, phase and freshness and projects only public fields",()=>{
  assert.deepEqual(readMaintenanceStatus({...status("updating"),secret:"private"},now),status("updating"));
  for(const value of [null,{},status("fake"),status("updating",now,"invalid"),status("completed",now-120001),status("draining",now-1800001),status("updating",now+120001),{...status("updating"),schema:2}])assert.equal(readMaintenanceStatus(value,now),null);
 });
 it("accepts optional verified progress and never treats recovery as 100%",()=>{
  assert.deepEqual(readMaintenanceStatus({...status("updating"),progress:65},now),{...status("updating"),progress:65});
  assert.equal(readMaintenanceStatus({...status("completed"),progress:100},now)?.progress,100);
  assert.equal(readMaintenanceStatus(status("updating"),now)?.progress,undefined);
  for(const [phase,progress] of [["updating",100],["completed",95],["recovering",50],["restored",100],["attention",35],["updating",-1],["updating",1.5],["updating","65"],["updating",null]])assert.equal(readMaintenanceStatus({...status(phase as string),progress},now),null);
 });
 it("suppresses regressing progress and retains recovery status",async()=>{
  const f=fixture();try{f.run();await f.respond({...status("updating"),progress:65});f.run();await f.respond({...status("updating"),progress:45});assert.equal(f.states.at(-1)?.status,null);f.run();await f.respond(status("recovering"));assert.equal(f.states.at(-1)?.status?.phase,"recovering");assert.equal(f.states.at(-1)?.status?.progress,undefined);}finally{f.stop();}
 });
 it("keeps every active phase visible and pauses previews only after preparing",()=>{
  for(const phase of ["preparing","draining","updating","verifying","recovering","attention"]){
   const v={status:decode(phase),uncertainUpdateId:null};const result=maintenancePresentation(v,`${a}:${phase}`);
   assert.equal(result.visible,true);assert.equal(result.dismissible,false);assert.equal(result.pause,phase!=="preparing");
  }
 });
 it("dismisses only terminal or unknown notices for the exact deployment",()=>{
  const done={status:decode("completed"),uncertainUpdateId:null};assert.equal(maintenancePresentation(done,null).visible,true);assert.equal(maintenancePresentation(done,`${a}:completed`).visible,false);
  assert.equal(maintenancePresentation({status:decode("completed",now,b),uncertainUpdateId:null},`${a}:completed`).visible,true);
  const unknown={status:null,uncertainUpdateId:a};assert.equal(maintenancePresentation(unknown,null).pause,false);assert.equal(maintenancePresentation(unknown,`${a}:unknown`).visible,false);assert.equal(maintenancePresentation(emptyMaintenanceObservation,null).visible,false);
  const holding=maintenancePresentation({...unknown,uncertainPaused:true},`${a}:unknown`);assert.equal(holding.pause,true);assert.equal(holding.dismissible,false);assert.equal(holding.visible,true);
 });
 it("staggers the first credential-free GET and never overlaps requests",async()=>{
  const f=fixture();try{assert.equal(f.requests.length,0);assert.equal(f.run(),1000);assert.equal(f.requests.length,1);assert.equal(f.timers.size,1);
   assert.equal(f.requests[0].url,"https://zoeskoul.com/api/zoebuild/maintenance");assert.equal(f.requests[0].init?.method,"GET");assert.equal(f.requests[0].init?.credentials,"omit");assert.equal(f.requests[0].init?.cache,"no-store");
   await f.respond(status("draining"));assert.equal(f.states[0].status?.phase,"draining");assert.equal(f.run(),5000);assert.equal(f.requests.length,2);
   await f.respond(status("completed"));assert.equal(f.states[1].status?.phase,"completed");assert.equal(f.run(),20000);
  }finally{f.stop();}
 });
 it("reports uncertainty, backs off on failure, and resumes only on fresh evidence",async()=>{
  const f=fixture();try{f.run();await f.respond(status("updating"));f.run();await f.respond({},503);
   assert.deepEqual(f.states.at(-1),{status:null,uncertainUpdateId:a,uncertainPaused:true});assert.equal(f.run(),6500);await f.respond({},503);assert.equal(f.run(),10500);
   await f.respond(status("preparing",now-1000));assert.equal(f.states.at(-1)?.status,null);assert.equal(f.run(),18500);
   await f.respond(status("completed"));assert.deepEqual(f.states.at(-1),{status:decode("completed"),uncertainUpdateId:null});assert.equal(f.run(),20000);
  }finally{f.stop();}
 });
 it("never fabricates an update on initial failure and aborts on teardown",async()=>{
  const f=fixture();f.run();await f.respond({},503);assert.deepEqual(f.states[0],emptyMaintenanceObservation);assert.equal(f.run(),20000);const signal=f.requests.at(-1)?.init?.signal;f.stop();assert.equal(signal?.aborted,true);assert.equal(f.timers.size,0);await f.respond(status("updating"));assert.equal(f.states.length,1);assert.equal(f.timers.size,0);
 });
 it("does not treat a timed-out response as confirmed completion",async()=>{
  const f=fixture();try{f.run();await f.respond(status("updating"));f.run();assert.equal(f.run(),5000);assert.equal(f.requests.at(-1)?.init?.signal?.aborted,true);await f.respond(status("completed"));assert.deepEqual(f.states.at(-1),{status:null,uncertainUpdateId:a,uncertainPaused:true});}finally{f.stop();}
 });
});
