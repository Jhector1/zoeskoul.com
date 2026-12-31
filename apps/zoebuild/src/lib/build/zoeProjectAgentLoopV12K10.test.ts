import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { assertAiJsonInputEnvelope } from "@zoeskoul/ai-json";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import {upgradeZoeAgentExistingMediaState,type ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import { runZoeProjectAgent, ZoeProjectAgentError } from "../../../tests/agentFixture";
import { createZoeProjectFileTools } from "./zoeProjectFileTools";
import { parseRunnerBuildDiagnostic } from "@zoeskoul/platform-server/server/runnerClient";
import { classifyZoeAgentBuildFeedback } from "./zoeAgentBuildFeedback";
import { applicationRepairs } from "./zoeApplicationRepairFixtures";
import type { TanstackCandidateBuildVerification } from "./zoeTanstackWorkerCandidate";

function workspace(files: Record<string,string>): WorkspaceStateV2 {
  const nodes: Record<string, unknown>[] = [];
  const folders = new Map<string,string>();
  for (const [path,content] of Object.entries(files)) {
    const parts = path.split("/");
    let parentId: string|null=null;
    for(let i=0;i<parts.length-1;i++) {
      const p=parts.slice(0,i+1).join("/");
      if(!folders.has(p)) {
        const id=`dir:${p}`;
        nodes.push({id,kind:"folder",name:parts[i],parentId,createdAt:1,updatedAt:1});
        folders.set(p,id);
      }
      parentId=folders.get(p)!;
    }
    nodes.push({id:`file:${path}`,kind:"file",name:parts.at(-1),parentId,content,createdAt:1,updatedAt:1});
  }
  return {version:2,language:"web",nodes,openTabs:[],activeFileId:null,entryFileId:null,
    stdin:"",expanded:[],leftPct:25} as unknown as WorkspaceStateV2;
}
const call = (kind:string, data:Record<string,unknown>={}) => JSON.stringify({
  kind,path:"",query:"",prefix:"",offset:0,limit:20,summary:"",edits:[],...data,
});


it.each(applicationRepairs)("$name preserves edits and corrects syntax, build and functional rejections",async fixture=>{
  const home="src/routes/index.tsx";
  const savedWorkspace=workspace({[home]:"export const Route = {};"});
  const badSyntax={path:fixture.path,create:true,content:fixture.source+"\nconst broken = ;"};
  const missingImport={...badSyntax,content:'import "./missing";\n'+fixture.source};
  const functionalFailure={...badSyntax,content:fixture.source.replace(fixture.route==="/projects/atrium"?"/projects/$slug":fixture.route,"/wrong")};
  const repaired={...badSyntax,content:fixture.source};
  let checkpoint:ZoeAgentCheckpointState|undefined;
  const calls:number[]=[];
  const built:string[]=[];
  const steps=[call("read",{path:home,limit:24000}),"{malformed",call("stage",{edits:[badSyntax]}),
    call("functional_plan",{query:JSON.stringify(fixture.plan)}),call("propose",{summary:"Syntax check"}),
    call("propose",{summary:"Build",edits:[missingImport]}),call("read_staged",{path:fixture.path,limit:24000}),
    call("propose",{summary:"Import removed",edits:[functionalFailure]}),call("propose",{summary:"Route repaired",edits:[repaired]})];
  const result=await runZoeProjectAgent({
    workspace:savedWorkspace,userRequest:`Implement ${fixture.name}`,conversation:[],system:"Implement application",
    project:{title:fixture.name,stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},
    functionalVerification:true,maxSteps:steps.length,recoverModelStep:()=>null,
    checkpoint:async (state,previous)=>{
      if(previous)expect(previous).toEqual(checkpoint);
      checkpoint=structuredClone(state);
    },
    validateCandidate:()=>null,
    verifyCandidate:async candidate=>{
      expect(checkpoint?.phase).toBe("verification-pending");
      expect(candidate.browserChecks).toEqual(fixture.plan);
      const [edit]=candidate.edits;
      built.push(edit!.content);
      if(edit?.content===missingImport.content){
        const buildDiagnostic=parseRunnerBuildDiagnostic({stage:"build",category:"nonzero-exit",exitCode:1,oomKilled:false,
          timedOut:false,logProbe:"available",compilerDiagnostics:[],buildFeedback:{tool:"vite",issues:[
            {code:"UNRESOLVED_IMPORT",path:fixture.path,line:1,column:8,subject:"./missing"},
          ]}}, {operation:"production-build",files:candidate.edits});
        return classifyZoeAgentBuildFeedback({state:"failed",reason:"runner-build-rejected",sourceVersion:2,browser:"not-run",
          snapshotSha256:"a".repeat(64),buildDiagnostic} as TanstackCandidateBuildVerification,2,new Set([fixture.path]));
      }
      return edit?.content===functionalFailure.content ? {state:"functional-repair",failedStep:0} : {state:"passed"};
    },
    generate:async (request,step)=>{
      calls.push(step);
      if(step===3)expect(checkpoint?.stagedEdits).toEqual([badSyntax]);
      if(step===5){
        expect(request.user).toContain("candidate-syntax-rejected");
        expect(request.user).toContain("TS1109");
      }
      if(step===6){
        const observation=JSON.parse(request.user).observations.at(-1);
        expect(observation.response.evidence.issues[0]).toMatchObject({path:fixture.path,subject:"./missing"});
        expect(observation.response.sourceExcerpts[0]).toMatchObject({text:'import "./missing";'});
      }
      if(step===7)expect(JSON.parse(request.user).observations.at(-1).response.content).toBe(missingImport.content);
      if(step===8)expect(request.user).toContain("BROWSER_FUNCTIONAL_STEP_FAILED");
      return {text:steps[step]!};
    },
  });
  expect(built).toEqual([missingImport.content,functionalFailure.content,repaired.content]);
  expect(calls).toEqual(steps.map((_,index)=>index));
  expect(JSON.parse(result.text).edits).toEqual([repaired]);
  expect(checkpoint).toMatchObject({phase:"proposal-ready",nextStep:steps.length,stagedEdits:[repaired],browserChecks:fixture.plan});
  expect(createZoeProjectFileTools(savedWorkspace).hasFile(fixture.path)).toBe(false);
});
function agent(ws:WorkspaceStateV2, steps:string[]) {
  const requests:string[]=[];
  return {requests, promise:runZoeProjectAgent({
    workspace:ws,userRequest:"Extract shared navigation",conversation:[],
    project:{title:"Forma",stackId:"react-vite-v1",sourceVersion:12,activePath:"src/App.tsx"},
    system:"Preserve design",maxSteps:steps.length,
    generate:async (request,step) => {
      requests.push(request.user);
      expect(step).toBe(requests.length-1);
      return {text:steps[step]!,metadata:{reasoningSummary:"Selected effort unchanged"}};
    },
  })};
}

describe("V12K10 project-wide tool-directed source inspection",()=>{
  it("resolves 260 source files, including every page beyond the earlier cutoff",()=>{
    const ws=workspace(Object.fromEntries(Array.from({length:260},(_,i)=>[
      `src/pages/page${String(i).padStart(3,"0")}.tsx`, `export default function Page(){return <main>${i}</main>}`])));
    const tools=createZoeProjectFileTools(ws);
    const first=tools.list({limit:100});
    const second=tools.list({limit:100,offset:first.nextOffset!});
    const last=tools.list({limit:100,offset:second.nextOffset!});
    expect([...first.entries,...second.entries,...last.entries]).toHaveLength(260);
    expect(last.nextOffset).toBeNull();
  });
  it("lets Zoé inspect the project, read original content and propose a shared component",async()=>{
    const source='export default function App(){return <header>FORMA</header>}';
    const ws=workspace({"src/App.tsx":source,"src/pages/contact.tsx":"export default function Contact(){return <main>contact</main>} "});
    const changes=[{path:"src/App.tsx",content:"import SiteHeader from './components/SiteHeader'; export default function App(){return <SiteHeader/>}",create:false},
      {path:"src/components/SiteHeader.tsx",content:"export default function SiteHeader(){return <header>FORMA</header>}",create:true}];
    const flow=agent(ws,[call("list",{limit:40}),call("read",{path:"src/App.tsx",limit:24000}),
      call("propose",{summary:"Consolidated shared header",edits:changes})]);
    const result=await flow.promise;
    expect(result.steps).toBe(3);
    expect(result.fullyReadPaths).toContain("src/App.tsx");
    expect(JSON.parse(result.text).edits).toEqual(changes);
    expect(flow.requests[1]).toContain("src/App.tsx");
    expect(flow.requests[2]).toContain(source);
    expect(ws.nodes.some(n=>n.kind==="file" && n.name==="SiteHeader.tsx")).toBe(false);
  });
  it("refuses an edit until the entire existing source has been inspected",async()=>{
    const content="A".repeat(25_000);
    const edits=[{path:"src/App.tsx",content:"fully revised",create:false}];
    const flow=agent(workspace({"src/App.tsx":content}),[
      call("read",{path:"src/App.tsx",limit:24000}),
      call("propose",{edits,summary:"premature"}),
      call("read",{path:"src/App.tsx",offset:24000,limit:1000}),
      call("propose",{edits,summary:"complete"}),
    ]);
    const result=await flow.promise;
    expect(result.steps).toBe(4);
    expect(result.fullyReadPaths).toContain("src/App.tsx");
    expect(flow.requests[2]).toContain("EXISTING_SOURCE_NOT_FULLY_READ");
  });
  it("fails closed at the execution limit; never saves or invents file contents",async()=>{
    const flow=agent(workspace({"src/App.tsx":"source"}),[
      call("list",{limit:10}),call("list",{limit:10}),
    ]);
    await expect(flow.promise).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
    expect(flow.requests).toHaveLength(2);
  });
  it("rejects credential file access without exposing its contents",async()=>{
    const fakeKey=["sk", "live", "abcdefghijklmnopqrstuvwxyz"].join("_");
    const flow=agent(workspace({"src/App.tsx":"app","src/secret.tsx":fakeKey}),[
      call("read",{path:"src/secret.tsx",limit:100}),
      call("propose",{edits:[],summary:"Cannot inspect protected source"}),
    ]);
    const result=await flow.promise;
    expect(result.text).toContain("Cannot inspect protected source");
    expect(flow.requests[1]).toContain("INVALID_PATH");
    expect(flow.requests[1]).not.toContain(fakeKey);
  });
});


describe("V1 bounded agent response correction",()=>{
  it("retains staged files through a settled incomplete response and malformed action",async()=>{
    const ws=workspace({"src/App.tsx":"export default function App(){return null}"});
    const draft={path:"src/components/Product.tsx",content:"export default function Product(){return null}",create:true};
    const prompts:string[]=[];
    const outputLimit=new Error("fixture terminal receipt");
    const steps=[call("read",{path:"src/App.tsx",limit:24000}),call("stage",{edits:[draft]}),null,"{bad JSON",call("propose",{summary:"Finished"})];
    const result=await runZoeProjectAgent({workspace:ws,userRequest:"Build a store",conversation:[],system:"Implement",
      project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null},maxSteps:5,
      recoverModelStep:error=>error===outputLimit?"OUTPUT_LIMIT":null,
      generate:async(request,step)=>{prompts.push(request.user);if(steps[step]===null)throw outputLimit;return {text:steps[step]!};}});
    expect(result.steps).toBe(5);expect(JSON.parse(result.text).edits).toEqual([draft]);
    expect(JSON.parse(prompts[3]!).observations.at(-1).response.reason).toBe("OUTPUT_LIMIT");
    expect(JSON.parse(prompts[4]!).observations.at(-1).response.reason).toBe("INVALID_ACTION");
    expect(ws.nodes.some(n=>n.kind==="file"&&n.name==="Product.tsx")).toBe(false);
  });
  it("stops on unknown provider outcomes without another step",async()=>{
    const failure=new Error("unknown outcome");let calls=0;
    await expect(runZoeProjectAgent({workspace:workspace({"src/App.tsx":"source"}),userRequest:"Build",conversation:[],system:"Implement",
      project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null},maxSteps:4,
      recoverModelStep:()=>null,generate:async()=>{calls++;throw failure;}})).rejects.toBe(failure);
    expect(calls).toBe(1);
  });
  it("never exceeds two response corrections or the remaining task limit",async()=>{
    for(const maxSteps of [2,6]) {
      let calls=0;
      await expect(runZoeProjectAgent({workspace:workspace({"src/App.tsx":"source"}),userRequest:"Build",conversation:[],system:"Implement",
        project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null},maxSteps,
        recoverModelStep:()=>null,generate:async()=>{calls++;return {text:"{invalid"};}})).rejects.toMatchObject({code:"AGENT_INVALID_RESPONSE"});
      expect(calls).toBe(Math.min(maxSteps,3));
    }
  });
  it("resets response recovery after a valid implementation action without losing staged work",async()=>{
    const ws=workspace({"src/App.tsx":"export default function App(){return null}"});
    const draft={path:"src/components/Product.tsx",content:"export default function Product(){return <article>Product</article>}",create:true};
    const steps=[call("read",{path:"src/App.tsx",limit:24000}),"{invalid",call("stage",{edits:[draft]}),"{invalid","{still invalid",call("propose",{summary:"Finished"})];
    const result=await runZoeProjectAgent({workspace:ws,userRequest:"Build a product view",conversation:[],system:"Implement",
      project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null},maxSteps:6,
      recoverModelStep:()=>null,generate:async(_request,step)=>({text:steps[step]!})});
    expect(result.steps).toBe(6);
    expect(JSON.parse(result.text)).toMatchObject({summary:"Finished",edits:[draft]});
    expect(ws.nodes.some(n=>n.kind==="file"&&n.name==="Product.tsx")).toBe(false);
  });
  it("rolls back all parts of an invalid final action before the next action",async()=>{
    const ws=workspace({"src/App.tsx":"source"});const seen:string[]=[];
    const steps=[call("read",{path:"src/App.tsx",limit:24000}),call("propose",{edits:[{path:"src/App.tsx",content:"discard",create:false}],patches:[{path:"src/App.tsx",before:2,after:"bad"}]}),call("propose",{edits:[{path:"src/App.tsx",content:"corrected",create:false}],summary:"Done"})];
    const result=await runZoeProjectAgent({workspace:ws,userRequest:"Build",conversation:[],system:"Implement",
      project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null},maxSteps:3,
      recoverModelStep:()=>null,generate:async(request,step)=>{seen.push(request.user);return {text:steps[step]!};}});
    expect(JSON.parse(seen[2]!).stagedFiles).toEqual([]);
    expect(JSON.parse(result.text).edits[0].content).toBe("corrected");
  });
});

describe("V1 private checkpoint lifecycle",()=>{
  const draft={path:"src/components/Cart.tsx",content:"export default function Cart(){return null}",create:true};
  const fixture=()=>({workspace:workspace({"src/App.tsx":"source"}),userRequest:"Build a store",conversation:[],system:"Implement",
    project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null},maxSteps:4});
  const actions=[call("read",{path:"src/App.tsx",limit:24000}),call("stage",{edits:[draft]}),call("propose",{summary:"Done"})];
  it("persists complete staged files before next call and keeps them on credit exhaustion",async()=>{
    const input=fixture();const saved:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState[]=[];let calls=0;const shortage=new Error("INSUFFICIENT_CREDITS");
    await expect(runZoeProjectAgent({...input,checkpoint:async state=>{saved.push(state);},generate:async(_request,step)=>{
      expect(saved.at(-1)?.nextStep).toBe(step);calls++;if(step===2)throw shortage;return{text:actions[step]!};}})).rejects.toBe(shortage);
    expect(calls).toBe(3);expect(saved.map(s=>s.nextStep)).toEqual([0,1,2]);expect(saved.at(-1)?.stagedEdits).toEqual([draft]);
    expect(input.workspace.nodes.some(n=>n.name==="Cart.tsx")).toBe(false);
  });
  it("fails before the next model call if durable persistence fails",async()=>{
    const failure=new Error("checkpoint unavailable");let calls=0;
    await expect(runZoeProjectAgent({...fixture(),checkpoint:async state=>{if(state.nextStep===2)throw failure;},generate:async(_request,step)=>{calls++;return{text:actions[step]!};}})).rejects.toBe(failure);
    expect(calls).toBe(2);
    calls=0;await expect(runZoeProjectAgent({...fixture(),checkpoint:async()=>{throw failure;},generate:async()=>{calls++;return{text:actions[0]!};}})).rejects.toBe(failure);expect(calls).toBe(0);
  });
  it("checkpoints the final proposal without saving verified source",async()=>{
    const input=fixture();const saved:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState[]=[];
    const result=await runZoeProjectAgent({...input,checkpoint:async state=>{saved.push(state);},generate:async(_request,step)=>({text:actions[step]!})});
    expect(saved.at(-1)).toMatchObject({nextStep:3,phase:"proposal-ready",proposalSummary:"Done",stagedEdits:[draft]});
    expect(JSON.parse(result.text).edits).toEqual([draft]);expect(input.workspace.nodes.some(n=>n.name==="Cart.tsx")).toBe(false);
  });
  it("keeps staged files at the execution ceiling",async()=>{
    const saved:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState[]=[];
    await expect(runZoeProjectAgent({...fixture(),maxSteps:2,checkpoint:async state=>{saved.push(state);},generate:async(_request,step)=>({text:actions[step]!})})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
    expect(saved.at(-1)).toMatchObject({nextStep:2,phase:"working",stagedEdits:[draft]});
  });
});


describe("V1 resume an authenticated durable checkpoint",()=>{
  const fixture=()=>({workspace:workspace({"src/App.tsx":"source"}),userRequest:"Build a store",conversation:[],system:"Implement",
    project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null},maxSteps:4});
  const draft={path:"src/components/Cart.tsx",content:"export default function Cart(){return null}",create:true};
  const actions=[call("read",{path:"src/App.tsx",limit:24000}),call("stage",{edits:[draft]}),call("propose",{summary:"Done"})];
  it("continues at the unpaid ordinal after credit renewal without repeating previous actions",async()=>{
    const input=fixture(),saved:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState[]=[];
    let stoppedRequest:unknown;
    const shortage=new Error("INSUFFICIENT_CREDITS");
    await expect(runZoeProjectAgent({...input,checkpoint:async state=>{saved.push(state);},generate:async(request,step)=>{
      if(step===2){stoppedRequest=request;throw shortage;}return{text:actions[step]!};}})).rejects.toBe(shortage);
    const paused=structuredClone(saved.at(-1)!);const calls:number[]=[];
    const result=await runZoeProjectAgent({...input,restoreCheckpoint:paused,checkpoint:async state=>{saved.push(state);},generate:async(request,step)=>{
      calls.push(step);expect(request).toEqual(stoppedRequest);return{text:actions[step]!};}});
    expect(calls).toEqual([2]);expect(JSON.parse(result.text).edits).toEqual([draft]);
    expect(saved.map(state=>state.nextStep)).toEqual([0,1,2,3]);expect(saved.at(-1)?.phase).toBe("proposal-ready");
    expect(input.workspace.nodes.some(n=>n.name==="Cart.tsx")).toBe(false);
  });
  it("recovers a ready proposal without any paid call or new checkpoint write",async()=>{
    const input=fixture(),saved:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState[]=[];
    const original=await runZoeProjectAgent({...input,checkpoint:async state=>{saved.push(state);},generate:async(_,step)=>({text:actions[step]!})});
    const ready=saved.at(-1)!;let calls=0,validations=0;
    const result=await runZoeProjectAgent({...input,restoreCheckpoint:ready,checkpoint:async()=>{throw Error("unexpected checkpoint write");},
      validateCandidate:()=>{validations++;return null;},generate:async()=>{calls++;throw Error("unexpected paid call");}});
    expect(result).toEqual(original);expect(calls).toBe(0);expect(validations).toBe(1);
    await expect(runZoeProjectAgent({...input,restoreCheckpoint:ready,checkpoint:async()=>{},validateCandidate:()=>"POLICY_REJECTED",
      generate:async()=>{throw Error("unexpected paid call");}})).rejects.toMatchObject({code:"AGENT_INVALID_RESPONSE"});
  });
  it("refuses mismatched inspection evidence before spending",async()=>{
    const input=fixture(),saved:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState[]=[];
    await runZoeProjectAgent({...input,checkpoint:async state=>{saved.push(state);},generate:async(_,step)=>({text:actions[step]!})});
    await expect(runZoeProjectAgent({...input,restoreCheckpoint:{...saved[2]!,fullyReadPaths:[]},checkpoint:async()=>{},generate:async()=>{throw Error("unexpected paid call");}})).rejects.toMatchObject({code:"AGENT_INVALID_RESPONSE"});
  });
});


describe("V1 autonomous isolated build and repair",()=>{
  type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
  const path="src/components/Cart.tsx";
  const bad={path,content:"export const subtotal:number='wrong'",create:true};
  const good={...bad,content:"export const subtotal:number=100"};
  const fixture=()=>({workspace:workspace({"src/App.tsx":"source"}),userRequest:"Build a store",conversation:[],system:"Implement",
    project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null},maxSteps:12});
  const first=call("propose",{summary:"Initial application",edits:[bad]});
  const repaired=call("propose",{summary:"Repaired application",edits:[good]});
  const failure={state:"repair" as const,diagnostics:[{code:"TS2322",path,line:1,column:14}]};
  function journal(){const saved:State[]=[];return {saved,checkpoint:async(state:State,previous?:State)=>{
    if(previous)expect(saved.at(-1)).toEqual(previous);saved.push(state);
  }};}
  it("checkpoints the rejected candidate before build and lets the AI fix it in the next ordinal",async()=>{
    const input=fixture(),{saved,checkpoint}=journal();let builds=0;const calls:number[]=[];
    const result=await runZoeProjectAgent({...input,checkpoint,verifyCandidate:async candidate=>{
      expect(saved.at(-1)?.phase).toBe("verification-pending");expect(saved.at(-1)?.stagedEdits).toEqual(candidate.edits);
      builds++;return builds===1?failure:{state:"passed"};},generate:async(request,step)=>{
        calls.push(step);if(step===0)return{text:first};const context=JSON.parse(request.user);
        expect(context.stagedPaths).toEqual([path]);expect(context.observations.at(-1).response.diagnostics).toEqual(failure.diagnostics);
        return{text:repaired};}});
    expect(calls).toEqual([0,1]);expect(builds).toBe(2);expect(JSON.parse(result.text).edits).toEqual([good]);
    expect(saved.map(s=>[s.nextStep,s.phase])).toEqual([[0,"working"],[1,"verification-pending"],[1,"working"],[2,"verification-pending"],[2,"proposal-ready"]]);
    expect(input.workspace.nodes.some(n=>n.name==="Cart.tsx")).toBe(false);
  });
  it("resumes an unavailable build at the last ordinal without another paid model call",async()=>{
    const input={...fixture(),maxSteps:2},{saved,checkpoint}=journal();let calls=0;
    await expect(runZoeProjectAgent({...input,checkpoint,verifyCandidate:async()=>({state:"paused"}),generate:async(_,step)=>{calls++;return{text:step===0?call("read",{path:"src/App.tsx",limit:24000}):first};}})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
    expect(saved.at(-1)).toMatchObject({nextStep:2,phase:"verification-pending",stagedEdits:[bad]});
    const result=await runZoeProjectAgent({...input,checkpoint,restoreCheckpoint:saved.at(-1),verifyCandidate:async()=>({state:"passed"}),generate:async()=>{throw Error("unexpected provider call");}});
    expect(calls).toBe(2);expect(JSON.parse(result.text).edits).toEqual([bad]);expect(saved.at(-1)?.phase).toBe("proposal-ready");
  });
  it("retains exact paused browser evidence at the same ordinal and retries without AI",async()=>{
    const input={...fixture(),maxSteps:2},{saved,checkpoint}=journal();let calls=0;
    await expect(runZoeProjectAgent({...input,checkpoint,verifyCandidate:async()=>({state:"paused",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"}),generate:async(_,step)=>{calls++;return{text:step===0?call("read",{path:"src/App.tsx",limit:24000}):first};}})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"});
    const pending=saved.at(-2)!,paused=saved.at(-1)!;
    expect(paused).toEqual({...pending,verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"});
    await expect(runZoeProjectAgent({...input,checkpoint,restoreCheckpoint:paused,verifyCandidate:async()=>({state:"paused",verificationPause:"BROWSER_RELAY_FAILURE"}),generate:async()=>{throw Error("unexpected provider call");}})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED",verificationPause:"BROWSER_RELAY_FAILURE"});
    expect(saved.at(-1)).toEqual({...pending,verificationPause:"BROWSER_RELAY_FAILURE"});
    const result=await runZoeProjectAgent({...input,checkpoint,restoreCheckpoint:saved.at(-1),verifyCandidate:async()=>({state:"passed"}),generate:async()=>{throw Error("unexpected provider call");}});
    expect(calls).toBe(2);expect(JSON.parse(result.text).edits).toEqual([bad]);expect(saved.at(-1)?.phase).toBe("proposal-ready");expect(saved.at(-1)?.verificationPause).toBeUndefined();
  });
  it("preserves compiler-rejected files and feedback when the repair cannot be funded",async()=>{
    const {saved,checkpoint}=journal(),shortage=Error("INSUFFICIENT_CREDITS");
    await expect(runZoeProjectAgent({...fixture(),checkpoint,verifyCandidate:async()=>failure,generate:async(_,step)=>{if(step===0)return{text:first};throw shortage;}})).rejects.toBe(shortage);
    expect(saved.at(-1)).toMatchObject({nextStep:1,phase:"working",stagedEdits:[bad]});
    expect(saved.at(-1)?.observations.at(-1)?.action).toBe("candidate-build-rejected");
  });
  it("does not run a build or another model call if the pending checkpoint cannot be saved",async()=>{
    let builds=0,calls=0;const unavailable=Error("checkpoint unavailable");
    await expect(runZoeProjectAgent({...fixture(),checkpoint:async state=>{if(state.phase==="verification-pending")throw unavailable;},
      verifyCandidate:async()=>{builds++;return{state:"passed"};},generate:async()=>{calls++;return{text:first};}})).rejects.toBe(unavailable);
    expect(builds).toBe(0);expect(calls).toBe(1);
  });
});

describe("durable bounded continuation",()=>{
  const input={workspace:workspace({"src/App.tsx":"source"}),userRequest:"Build a store",conversation:[],system:"Implement",
    project:{title:"Store",stackId:"react-vite-v1",sourceVersion:2,activePath:null}};
  const draft={path:"src/components/Cart.tsx",content:"export const cart=1",create:true};
  type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
  it("preserves staged code at step 12; only explicit resume opens the next slice",async()=>{
    let saved:State|undefined; const calls:number[]=[];
    const checkpoint=async(state:State)=>{saved=state;};
    await expect(runZoeProjectAgent({...input,checkpoint,generate:async(_,step)=>{
      calls.push(step);return{text:step===1?call("stage",{edits:[draft]}):call("read",{path:"src/App.tsx",limit:24000})};
    }})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
    expect(saved).toMatchObject({nextStep:12,phase:"working",stagedEdits:[draft]});
    await expect(runZoeProjectAgent({...input,checkpoint,restoreCheckpoint:saved,generate:async()=>{throw Error("unexpected dispatch");}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
    const result=await runZoeProjectAgent({...input,checkpoint,restoreCheckpoint:saved,resumeCheckpoint:true,generate:async(request,step)=>{
      calls.push(step);expect(JSON.parse(request.user).stepsRemaining).toBe(12);return{text:call("propose",{summary:"Done"})};
    }});
    expect(calls).toEqual(Array.from({length:13},(_,i)=>i));expect(JSON.parse(result.text).edits).toEqual([draft]);
    expect(saved).toMatchObject({nextStep:13,phase:"proposal-ready",stagedEdits:[draft]});
  });
  it("advances a known settled rejected final ordinal and retains staged code",async()=>{
    let saved:State|undefined;const rejected=Error("known settled rejection");
    await expect(runZoeProjectAgent({...input,maxSteps:3,checkpoint:async state=>{saved=state;},recoverModelStep:e=>e===rejected?"OUTPUT_LIMIT":null,
      generate:async(_,step)=>{if(step===2)throw rejected;return{text:step===0?call("read",{path:"src/App.tsx",limit:24000}):call("stage",{edits:[draft]})};}
    })).rejects.toBe(rejected);
    expect(saved).toMatchObject({nextStep:3,phase:"working",stagedEdits:[draft]});
  });
  it("keeps a structurally allowed final candidate privately when validation rejects it",async()=>{
    let saved:State|undefined;const draft={path:"src/components/Cart.tsx",content:"export const cart=1",create:true};
    await expect(runZoeProjectAgent({...input,project:{...input.project,stackId:"tanstack-start-v1"},maxSteps:2,checkpoint:async state=>{saved=state;},validateCandidate:()=>"BUILD_EDIT_INVALID",
      generate:async(_,step)=>({text:step===0?call("read",{path:"src/App.tsx",limit:24000}):call("propose",{edits:[draft],summary:"Candidate"})})
    })).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
    expect(saved).toMatchObject({nextStep:2,phase:"working",stagedEdits:[draft]});
  });
});

describe("durable intermediate verification",()=>{
  it("verifies a persisted staged candidate and returns compiler evidence without promotion",async()=>{
    const ws=workspace({"src/App.tsx":"source"});
    const draft={path:"src/components/Cart.tsx",content:"export const cart=1",create:true};
    let saved:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState|undefined;
    let builds=0;
    const common:Parameters<typeof runZoeProjectAgent>[0]={workspace:ws,userRequest:"Build a store",conversation:[],system:"Implement",
      project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},
      checkpoint:async(state,previous)=>{if(previous)expect(previous).toEqual(saved);saved=structuredClone(state);},
      validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
      verifyCandidate:async(candidate)=>{builds++;expect(saved?.phase).toBe("verification-pending");expect(saved?.stagedEdits).toEqual(candidate.edits);
        return {state:"repair",diagnostics:[{code:"TS2322",path:draft.path,line:1,column:1}]};},
      generate:async(_,step)=>({text:step===0?call("read",{path:"src/App.tsx",limit:24000}):call("stage",{edits:[draft]})})};
    await expect(runZoeProjectAgent({...common,maxSteps:2})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:true}});
    expect(builds).toBe(1);expect(saved).toMatchObject({nextStep:2,phase:"working",stagedEdits:[draft]});
    expect(saved?.observations.at(-1)?.action).toBe("candidate-build-rejected");
    const restored=structuredClone(saved!);
    await expect(runZoeProjectAgent({...common,maxSteps:3,restoreCheckpoint:restored,resumeCheckpoint:true,
      generate:async(request,step)=>{expect(step).toBe(2);expect(JSON.parse(request.user).currentStagedSources[0].content).toBe(draft.content);
        return {text:call("read",{path:"src/App.tsx",limit:24000})};}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:false}});
    expect(builds).toBe(1);expect(saved?.stagedEdits).toEqual([draft]);
    expect(ws.nodes.some(node=>node.kind==="file"&&node.name==="Cart.tsx")).toBe(false);
    const old={...restored,nextStep:12,observations:restored.observations.filter(item=>!item.arguments.draftSha256)};
    saved=old;
    await expect(runZoeProjectAgent({...common,restoreCheckpoint:old,resumeCheckpoint:true,
      generate:async(_,step)=>{expect(step).toBeGreaterThanOrEqual(12);expect(builds).toBe(2);expect(saved?.phase).toBe("working");
        return {text:call("read",{path:"src/App.tsx",limit:24000})};}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
    // Repeated reads of the exact visible source are not progress; the slice
    // pauses after the existing three-action guard instead of spending to 24.
    expect(builds).toBe(2);expect(saved?.nextStep).toBe(15);
  });
});

describe("V1 adaptive context recovery on an existing checkpoint",()=>{
  it("continues ordinal 37 after a large inspection context without dropping any draft files",async()=>{
    const drafts=Array.from({length:8},(_,i)=>({path:`src/components/Item${i}.tsx`,content:`export const item${i} = ${i};\n`+"// source\n".repeat(1800),create:true}));
    const restored:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState={nextStep:37,phase:"working",stagedEdits:drafts,
      inspected:[["src/data/base.ts",[{start:0,end:80000}]]],fullyReadPaths:[],observations:[{action:"read",arguments:{path:"src/data/base.ts"},response:{path:"src/data/base.ts",offset:0,totalCharacters:100000,content:"x".repeat(80000),nextOffset:80000}}],responseCorrections:0};
    const checkpoints:typeof restored[]=[];const attempts:number[]=[];let dispatched=0;
    const original=structuredClone(restored);
    const result=await runZoeProjectAgent({workspace:workspace({"src/data/base.ts":"x".repeat(100000)}),userRequest:"Build complete store",conversation:[],system:"Implement",
      project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},restoreCheckpoint:restored,resumeCheckpoint:true,
      checkpoint:async state=>{checkpoints.push(state);},validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
      verifyCandidate:async()=>({state:"passed"}),generate:async(request,step)=>{
        attempts.push(step);
        assertAiJsonInputEnvelope(request,64*1024);
        dispatched++;expect(JSON.parse(request.user).stagedFiles).toHaveLength(8);return{text:call("propose",{summary:"Complete"})};
      }});
    expect(attempts.length).toBeGreaterThan(1);expect(new Set(attempts)).toEqual(new Set([37]));expect(dispatched).toBe(1);
    expect(result.steps).toBe(38);expect(JSON.parse(result.text).edits).toEqual(drafts);
    expect(checkpoints.at(-1)?.phase).toBe("proposal-ready");expect(checkpoints.at(-1)?.nextStep).toBe(38);
    expect(restored).toEqual(original);
  });
});


describe("authoritative draft recovery after stale structural preflight",()=>{
  it("rechecks a previously rejected step-72 draft before another paid call, preserving the exact CAS payload",async()=>{
    const path="src/routes/index.tsx", original="old source", content="new source";
    const draft={path,content,create:true};
    const digest=createHash("sha256").update(JSON.stringify([draft])).digest("hex");
    const restored:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState={nextStep:72,phase:"working",stagedEdits:[draft],
      inspected:[[path,[{start:0,end:original.length}]]],fullyReadPaths:[path],responseCorrections:0,
      observations:[{action:"candidate-intermediate-preflight",arguments:{draftSha256:digest},response:{code:"BUILD_EDIT_INVALID"}}]};
    let saved=structuredClone(restored),builds=0,dispatches=0;
    const output=await runZoeProjectAgent({workspace:workspace({[path]:original}),userRequest:"Build store",conversation:[],system:"Implement",
      project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},restoreCheckpoint:restored,resumeCheckpoint:true,
      checkpoint:async(state,previous)=>{if(previous){expect(previous).toEqual(saved);expect(state.stagedEdits).toEqual(previous.stagedEdits);}saved=structuredClone(state);},
      validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
      verifyCandidate:async()=>{builds++;expect(saved.phase).toBe("verification-pending");return {state:"passed"};},
      generate:async(request,step)=>{dispatches++;expect(step).toBe(72);expect(builds).toBe(1);expect(saved.phase).toBe("working");
        expect(JSON.parse(request.user).stagedFiles[0].create).toBe(false);
        return {text:call("propose",{summary:"Store"})};}});
    expect(builds).toBe(2);expect(dispatches).toBe(1);expect(output.steps).toBe(73);expect(saved.phase).toBe("proposal-ready");
    expect(restored.stagedEdits).toEqual([draft]);
  });
  it("classifies new actions from the frozen base before requiring existing-file coverage",async()=>{
    const path="src/routes/index.tsx", original="original", created="src/components/Cart.tsx";
    const saved:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState[]=[];
    const actions=[call("read",{path,limit:24000}),call("stage",{edits:[{path,content:"updated",create:true},{path:created,content:"cart",create:false}]}),call("propose",{summary:"Done"})];
    const output=await runZoeProjectAgent({workspace:workspace({[path]:original}),userRequest:"Build store",conversation:[],system:"Implement",
      project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},maxSteps:3,
      checkpoint:async(state)=>{saved.push(state);},generate:async(_,step)=>({text:actions[step]!})});
    expect(JSON.parse(output.text).edits).toEqual([{path,content:"updated",create:false},{path:created,content:"cart",create:true}]);
    expect(saved.at(-1)?.stagedEdits).toEqual(JSON.parse(output.text).edits);
  });
});

it("supplies small project working source and compiler-affected files before another model inspection",async()=>{
  const home="src/routes/index.tsx",checkout="src/routes/checkout.tsx",cart="src/lib/cart.tsx";
  const original="export const Route = 1";
  const drafts=[{path:checkout,create:true,content:"import {cart} from '../lib/cart'; export const checkout=cart.missing"},
    {path:cart,create:true,content:"export const cart={items:[]}"},
    {path:"src/styles.css",create:true,content:"body {color:red}".repeat(4000)}];
  const restored:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState={nextStep:72,phase:"working",stagedEdits:drafts,
    inspected:[[home,[{start:0,end:original.length}]]],fullyReadPaths:[home],responseCorrections:0,observations:[]};
  let builds=0,calls=0;
  const output=await runZoeProjectAgent({workspace:workspace({[home]:original,"src/data/products.ts":"export const products=[]"}),
    userRequest:"Build a shop",conversation:[],system:"Implement",project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},
    contextPayloadBytes:128*1024,restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async()=>{},validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    verifyCandidate:async()=>++builds===1?{state:"repair",diagnostics:[{code:"TS2339",path:checkout,line:1,column:65}]}:{state:"passed"},
    generate:async(request,step)=>{calls++;expect(step).toBe(72);const context=JSON.parse(request.user);
      expect(context.currentStagedSources.slice(0,2).map((x:{path:string})=>x.path).sort()).toEqual([cart,checkout].sort());
      expect(context.prefetchedSources.map((x:{path:string})=>x.path)).toContain("src/data/products.ts");
      expect(context.observations.at(-1).response.diagnostics[0].code).toBe("TS2339");
      return {text:call("propose",{summary:"Repaired",patches:[{path:checkout,before:"cart.missing",after:"cart.items"}]})};}});
  expect(calls).toBe(1);expect(builds).toBe(2);expect(output.steps).toBe(73);
  expect(JSON.parse(output.text).edits.find((x:{path:string})=>x.path===checkout).content).toContain("cart.items");
});

it("uses server-only media tools and freezes their mode before the first paid call",async()=>{
  const ws=workspace({"src/routes/index.tsx":"export const Route = {};"});
  const assetId=`asset_${"a".repeat(32)}`;
  const reference=`__zoebuild_media/v1/${assetId}/image-card-v1/${"b".repeat(64)}.webp`;
  const states:import("./zoeAgentCheckpointState").ZoeAgentCheckpointState[]=[];
  const toolActions:string[]=[];
  const result=await runZoeProjectAgent({workspace:ws,project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Use my existing photo",conversation:[],system:"Test",maxSteps:3,
    checkpoint:async state=>{states.push(state);},verifyCandidate:async()=>({state:"passed"}),
    mediaTool:async action=>{toolActions.push(action.kind);return action.kind==="media_list"?{items:[{assetId}],nextCursor:null}:{assetId,reference};},
    generate:async(request,step)=>{
      expect(states[0]?.mediaReuse).toBe(true);
      expect(JSON.stringify(request.responseJsonSchema)).toContain("media_select");
      if(step===2)expect(request.user).toContain(reference);
      return {text:[call("media_list"),call("media_select",{path:assetId,query:"image-card"}),call("propose",{summary:"No source change"})][step]!};
    }});
  expect(result.steps).toBe(3);
  expect(toolActions).toEqual(["media_list","media_select"]);
  expect(states[2]?.observations).toContainEqual({action:"media_select",arguments:{path:assetId,query:"image-card"},response:{assetId,reference}});
  expect(states.every(s=>s.mediaReuse===true)).toBe(true);
  let dispatched=0;
  await expect(runZoeProjectAgent({workspace:ws,project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Use my existing photo",conversation:[],system:"Test",maxSteps:3,
    checkpoint:async()=>{},verifyCandidate:async()=>({state:"passed"}),restoreCheckpoint:states[1],generate:async()=>{dispatched++;return {text:call("propose")};}})).rejects.toThrow("AGENT_INVALID_RESPONSE");
  expect(dispatched).toBe(0);
});

it("preserves a new image intent before dispatch and resumes it without repeating the paid text action",async()=>{
  type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
  let saved:State|undefined, textCalls=0, mediaCalls=0, freshJobs=0;
  const jobs=new Map<string,{state:"ready";assetId:string;reference:string}>();
  const input={workspace:workspace({"src/routes/index.tsx":"export const Route = {};"}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Create a product image",conversation:[],system:"Test",maxSteps:2,
    checkpoint:async(state:State,previous?:State)=>{if(previous)expect(previous).toEqual(saved);saved=structuredClone(state);},
    verifyCandidate:async()=>({state:"passed" as const}),mediaTool:async()=>({items:[]}),
    mediaGenerate:async(intent:import("./zoeAgentMediaIntent").ZoeAgentImageIntent)=>{
      mediaCalls++;expect(saved?.phase).toBe("media-pending");expect(saved?.pendingImage).toEqual(intent);expect(saved?.nextStep).toBe(1);
      let result=jobs.get(intent.requestId);
      if(!result){freshJobs++;const assetId=`asset_${intent.requestId.replaceAll("-","")}`;result={state:"ready",assetId,reference:`__zoebuild_media/v1/${assetId}/image-card-v1/${"b".repeat(64)}.webp`};jobs.set(intent.requestId,result);throw Error("SIMULATED_LOST_ACK");}
      return result;
    }};
  await expect(runZoeProjectAgent({...input,generate:async(_,step)=>{textCalls++;expect(step).toBe(0);return {text:call("media_generate",{path:"image-card",prefix:"1:1",query:"A blue dress"})};}})).rejects.toThrow("SIMULATED_LOST_ACK");
  const pending=saved!;
  expect(pending.mediaGeneration).toBe(true);expect(pending.pendingImage?.prompt).toBe("A blue dress");expect(pending.nextStep).toBe(1);
  const result=await runZoeProjectAgent({...input,restoreCheckpoint:pending,generate:async(request,step)=>{
    textCalls++;expect(step).toBe(1);expect(saved?.phase).toBe("working");expect(saved?.pendingImage).toBe(undefined);expect(request.user).toContain(jobs.get(pending.pendingImage!.requestId)!.reference);return {text:call("propose",{summary:"No source change"})};}});
  expect(result.steps).toBe(2);expect(textCalls).toBe(2);expect(mediaCalls).toBe(2);expect(freshJobs).toBe(1);
});

it("keeps a pending image unresolved when the trusted media port pauses or returns a foreign asset",async()=>{
  type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
  let saved:State|undefined,modelCalls=0;
  const input={workspace:workspace({"src/routes/index.tsx":"export const Route = {};"}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Create image",conversation:[],system:"Test",maxSteps:2,
    checkpoint:async(state:State)=>{saved=structuredClone(state);},verifyCandidate:async()=>({state:"passed" as const}),mediaTool:async()=>({items:[]}),
    generate:async()=>{modelCalls++;return {text:call("media_generate",{path:"image-card",prefix:"1:1",query:"A dress"})};}};
  await expect(runZoeProjectAgent({...input,mediaGenerate:async()=>({state:"paused"})})).rejects.toThrow("AGENT_MEDIA_PAUSED");
  const pending=saved!;expect(pending.pendingImage?.prompt).toBe("A dress");
  await expect(runZoeProjectAgent({...input,restoreCheckpoint:pending,mediaGenerate:async()=>({state:"ready",assetId:"asset_"+"a".repeat(32),reference:"https://example.com/image.png"})})).rejects.toThrow("AGENT_MEDIA_RECEIPT_INVALID");
  expect(saved).toEqual(pending);expect(modelCalls).toBe(1);
});

it("resumes an explicitly upgraded pending candidate from its exact ordinal, selects existing media, then verifies all retained edits",async()=>{
  const home="src/routes/index.tsx",source="export const Route = {};",component="src/components/Product.tsx";
  const ws=workspace({[home]:source});const assetId=`asset_${"a".repeat(32)}`;
  const reference=`__zoebuild_media/v1/${assetId}/image-card-v1/${"b".repeat(64)}.webp`;
  const previous:ZoeAgentCheckpointState={nextStep:78,phase:"verification-pending",proposalSummary:"Shop",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED",
    fullyReadPaths:[home],inspected:[[home,[{start:0,end:source.length}]]],observations:[],responseCorrections:0,
    stagedEdits:[{path:home,content:"export const Route = {shop:true};",create:false},{path:component,content:"export const photo='external';",create:true}]};
  const restored=upgradeZoeAgentExistingMediaState(previous),before=JSON.stringify(ws);
  const states:ZoeAgentCheckpointState[]=[];const steps:number[]=[];let builds=0;
  const output=await runZoeProjectAgent({workspace:ws,project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},userRequest:"Use my existing photo",conversation:[],system:"Test",
    restoreCheckpoint:restored,resumeCheckpoint:true,mediaOptimization:true,checkpoint:async state=>{states.push(state);},validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    verifyCandidate:async candidate=>{builds++;expect(candidate.edits).toHaveLength(2);expect(candidate.edits[0]).toEqual(previous.stagedEdits[0]);expect(candidate.edits[1]!.content).toContain(reference);return {state:"passed"};},
    mediaTool:async action=>action.kind==="media_list"?{items:[{assetId}],nextCursor:null}:{assetId,reference},
    generate:async(request,step)=>{steps.push(step);expect(JSON.stringify(request.responseJsonSchema)).toContain("media_select");expect(JSON.stringify(request.responseJsonSchema)).not.toContain("media_generate");
      if(step===78){expect(request.user).toContain("BROWSER_EXTERNAL_RESOURCE_BLOCKED");return {text:call("media_list")};}
      if(step===79)return {text:call("media_select",{path:assetId,query:"image-card"})};
      expect(request.user).toContain(reference);return {text:call("propose",{summary:"Existing image placed",patches:[{path:component,before:"'external'",after:`import.meta.env.BASE_URL + '${reference}'`}]})};
    }});
  expect(steps).toEqual([78,79,80]);expect(builds).toBe(1);expect(output.steps).toBe(81);expect(states.at(-1)?.phase).toBe("proposal-ready");
  expect(states.every(state=>state.mediaReuse===true&&state.mediaOptimization===true&&!state.mediaGeneration)).toBe(true);expect(JSON.stringify(ws)).toBe(before);
});

it("retains bounded source-investigation feedback and pauses an unchanged rejected draft instead of repeating paid repair",async()=>{
  const path="src/routes/index.tsx",source="export const Route = {};",draft={path,content:"export const Route = {shop:true};",create:false};
  const previous:ZoeAgentCheckpointState={nextStep:78,phase:"verification-pending",proposalSummary:"Shop",stagedEdits:[draft],fullyReadPaths:[path],inspected:[[path,[{start:0,end:source.length}]]],observations:[],responseCorrections:0};
  const state=upgradeZoeAgentExistingMediaState(previous),saved:ZoeAgentCheckpointState[]=[],steps:number[]=[];
  let builds=0;
  await expect(runZoeProjectAgent({workspace:workspace({[path]:source}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},userRequest:"Use existing images",conversation:[],system:"Test",
    restoreCheckpoint:state,resumeCheckpoint:true,mediaOptimization:true,mediaTool:async()=>({items:[]}),checkpoint:async s=>{saved.push(s);},validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    verifyCandidate:async()=>{builds++;return {state:"source-investigation",diagnostic:{code:"BROWSER_EXTERNAL_RESOURCE_BLOCKED",route:"/"}};},
    generate:async(request,step)=>{steps.push(step);if(step===79)expect(request.user).toContain("candidate-source-investigation");return {text:call("propose",{summary:"Same draft"})};}
  })).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"});
  expect(steps).toEqual([78,79]);expect(builds).toBe(2);expect(saved.at(-1)).toMatchObject({phase:"verification-pending",nextStep:80,stagedEdits:[draft],verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"});
});


describe("durable bundler investigation",()=>{
  const path="src/routes/index.tsx",source="export const Route = {};";
  const draft={path,content:"import {Cart} from './missing'; export const Route = {Cart};",create:false};
  const repaired={...draft,content:"const Cart = () => null; export const Route = {Cart};"};
  const restored:ZoeAgentCheckpointState={nextStep:84,phase:"verification-pending",proposalSummary:"Shop",stagedEdits:[draft],fullyReadPaths:[path],inspected:[[path,[{start:0,end:source.length}]]],observations:[],responseCorrections:0};
  const feedback={state:"build-investigation" as const,evidence:{tool:"vite" as const,issues:[{code:"UNRESOLVED_IMPORT" as const,path,line:1,column:20,subject:"./missing"}]},globalCompilerCodes:[]};
  function fixture(){return {workspace:workspace({[path]:source}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},userRequest:"Build shop",conversation:[],system:"Test",restoreCheckpoint:restored,resumeCheckpoint:true,validateCandidate:()=>null,validateIntermediateCandidate:()=>null};}
  it("persists source-scoped feedback at the original pending ordinal before the next model request and verifies the repair",async()=>{
    const saved:ZoeAgentCheckpointState[]=[],steps:number[]=[];let builds=0;
    const input=fixture(),before=JSON.stringify(input.workspace);
    const result=await runZoeProjectAgent({...input,checkpoint:async s=>{saved.push(s);},verifyCandidate:async candidate=>{
      builds++;expect(candidate.edits).toEqual(builds===1?[draft]:[repaired]);return builds===1?feedback:{state:"passed"};
    },generate:async(request,step)=>{
      steps.push(step);expect(saved.at(-1)).toMatchObject({nextStep:84,phase:"working",stagedEdits:[draft]});
      expect(request.user).toContain("candidate-build-investigation");expect(request.user).toContain("./missing");
      return {text:call("propose",{summary:"Repaired",edits:[repaired]})};
    }});
    expect(steps).toEqual([84]);expect(builds).toBe(2);expect(result.steps).toBe(85);
    expect(saved.at(-1)).toMatchObject({nextStep:85,phase:"proposal-ready",stagedEdits:[repaired]});expect(JSON.stringify(input.workspace)).toBe(before);
  });
  it("compacts restored read observations without mutating the previous CAS snapshot",async()=>{
    const pending:ZoeAgentCheckpointState={...restored,mediaReuse:true,mediaOptimization:true,observations:[
      {action:"read_staged",arguments:{path},response:{path,content:draft.content}},
      {action:"inspect",arguments:{},response:{reads:[{path,content:source}]}},
      {action:"read_many",arguments:{},response:{reads:[{result:{path,content:source}}]}},
    ]};
    const before=JSON.stringify(pending);let durable=structuredClone(pending),dispatches=0;
    const interrupted=Error("SYNTHETIC_NO_PROVIDER");
    await expect(runZoeProjectAgent({...fixture(),restoreCheckpoint:pending,mediaOptimization:true,mediaTool:async()=>({items:[]}),
      checkpoint:async(state,previous)=>{
        expect(JSON.stringify(previous)).toBe(JSON.stringify(durable));
        durable=structuredClone(state);
      },verifyCandidate:async()=>feedback,generate:async(_,step)=>{
        expect(step).toBe(84);dispatches++;throw interrupted;
      }})).rejects.toBe(interrupted);
    expect(dispatches).toBe(1);expect(JSON.stringify(pending)).toBe(before);
    expect(durable).toMatchObject({nextStep:84,phase:"working",stagedEdits:[draft],mediaReuse:true,mediaOptimization:true});
    expect(durable.observations[0]?.response).toMatchObject({content:"[already staged; reread if needed]"});
    expect(durable.observations.at(-1)?.action).toBe("candidate-build-investigation");
  });
  it("preserves the same rejected draft and pauses after one investigation when the draft is unchanged",async()=>{
    const saved:ZoeAgentCheckpointState[]=[],steps:number[]=[];let builds=0;
    await expect(runZoeProjectAgent({...fixture(),checkpoint:async s=>{saved.push(s);},verifyCandidate:async()=>{builds++;return feedback;},
      generate:async(request,step)=>{steps.push(step);expect(request.user).toContain("candidate-build-investigation");return {text:call("propose",{summary:"Same"})};}
    })).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
    expect(steps).toEqual([84]);expect(builds).toBe(1);expect(saved.at(-1)).toMatchObject({nextStep:85,phase:"verification-pending",stagedEdits:[draft]});
    await expect(runZoeProjectAgent({...fixture(),restoreCheckpoint:saved.at(-1),checkpoint:async s=>{saved.push(s);},verifyCandidate:async()=>feedback,
      generate:async()=>{throw Error("unexpected paid step");}})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
  });
  it("retains feedback and exact staged source if the next funded repair cannot start",async()=>{
    const saved:ZoeAgentCheckpointState[]=[],shortage=Error("INSUFFICIENT_CREDITS");
    await expect(runZoeProjectAgent({...fixture(),checkpoint:async s=>{saved.push(s);},verifyCandidate:async()=>feedback,generate:async()=>{throw shortage;}})).rejects.toBe(shortage);
    expect(saved.at(-1)).toMatchObject({nextStep:84,phase:"working",stagedEdits:[draft]});expect(saved.at(-1)?.observations.at(-1)?.action).toBe("candidate-build-investigation");
  });
});

describe("VERIFY1B frozen functional plan",()=>{
  const path="src/routes/index.tsx", source="export const Route = {};";
  const draft={path,content:"export const Route = {broken:true};",create:false};
  const repaired={...draft,content:"export const Route = {broken:false};"};
  const plan=[{op:"click",role:"button",name:"Add item"},{op:"assert-text",text:"1 item"}] as const;
  const fixture={workspace:workspace({[path]:source}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},userRequest:"Add cart",conversation:[],system:"Test",functionalVerification:true as const,validateCandidate:()=>null};
  const restored:ZoeAgentCheckpointState={nextStep:84,phase:"verification-pending",proposalSummary:"Cart",functionalVerification:true,browserChecks:plan,stagedEdits:[draft],fullyReadPaths:[path],inspected:[[path,[{start:0,end:source.length}]]],observations:[],responseCorrections:0};
  it("requires a selected plan before final verification, preserves it and rejects replacement",async()=>{
    const states:ZoeAgentCheckpointState[]=[];let builds=0;
    const actions=[call("read",{path,limit:24000}),call("propose",{summary:"Cart",edits:[draft]}),call("functional_plan",{query:JSON.stringify(plan)}),call("functional_plan",{query:JSON.stringify([{op:"assert-text",text:"easy"}])}),call("propose",{summary:"Cart"})];
    const result=await runZoeProjectAgent({...fixture,maxSteps:actions.length,checkpoint:async state=>{states.push(state);},verifyCandidate:async candidate=>{
      builds++;expect(candidate.browserChecks).toEqual(plan);expect(states.at(-1)).toMatchObject({phase:"verification-pending",browserChecks:plan});return {state:"passed"};
    },generate:async(_request,step)=>({text:actions[step]!})});
    expect(result.steps).toBe(5);expect(builds).toBe(1);expect(states.at(-1)).toMatchObject({phase:"proposal-ready",browserChecks:plan});
    expect(states.flatMap(s=>s.observations).some(o=>o.action==="propose-rejected" && (o.response as {reason:string}).reason==="FUNCTIONAL_PLAN_REQUIRED")).toBe(true);
    expect(states.flatMap(s=>s.observations).some(o=>o.action==="functional-plan-rejected" && (o.response as {reason:string}).reason==="PLAN_ALREADY_FROZEN")).toBe(true);
  });
  it("resumes the exact pending plan, persists actual failed-step evidence before model repair, then verifies correction",async()=>{
    let durable=structuredClone(restored),builds=0;const modelSteps:number[]=[];
    const result=await runZoeProjectAgent({...fixture,restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async(state,previous)=>{
      if(previous)expect(previous).toEqual(durable);durable=structuredClone(state);
    },verifyCandidate:async candidate=>{builds++;expect(candidate.browserChecks).toEqual(plan);expect(candidate.edits).toEqual(builds===1?[draft]:[repaired]);return builds===1?{state:"functional-repair",failedStep:1}:{state:"passed"};},generate:async(request,step)=>{
      modelSteps.push(step);expect(durable).toMatchObject({phase:"working",nextStep:84,browserChecks:plan,stagedEdits:[draft]});expect(request.user).toContain("candidate-functional-rejected");expect(request.user).toContain("1 item");return {text:call("propose",{summary:"Corrected",edits:[repaired]})};
    }});
    expect(modelSteps).toEqual([84]);expect(result.steps).toBe(85);expect(builds).toBe(2);expect(durable).toMatchObject({phase:"proposal-ready",browserChecks:plan,stagedEdits:[repaired]});
  });
  it("corrects only an exact failed text assertion to role/name, keeps the draft, and reruns the complete plan",async()=>{
    let durable=structuredClone(restored),builds=0;const modelSteps:number[]=[];
    const corrected=[plan[0],{op:"assert-role",role:"link",name:"1 item"}] as const;
    const result=await runZoeProjectAgent({...fixture,restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async(state,previous)=>{
      if(previous)expect(previous).toEqual(durable);durable=structuredClone(state);
    },verifyCandidate:async candidate=>{builds++;expect(candidate.edits).toEqual([draft]);expect(candidate.browserChecks).toEqual(builds===1?plan:corrected);return builds===1?{state:"functional-repair",failedStep:1}:{state:"passed"};},generate:async(request,step)=>{
      modelSteps.push(step);
      if(step===84){expect(JSON.parse(request.user).functionalFailedStep).toBe(1);return {text:call("functional_plan",{query:JSON.stringify([plan[0],{op:"assert-role",role:"link",name:"wrong"}])})};}
      if(step===85)return {text:call("functional_plan",{query:JSON.stringify(corrected)})};
      expect(durable.browserPlanCorrections).toEqual([{failedStep:1,originalText:"1 item",role:"link",draftSha256:expect.stringMatching(/^[a-f0-9]{64}$/)}]);
      return {text:call("propose",{summary:"Cart"})};
    }});
    expect(modelSteps).toEqual([84,85,86]);expect(result.steps).toBe(87);expect(builds).toBe(2);
    expect(durable).toMatchObject({phase:"proposal-ready",browserChecks:corrected,stagedEdits:[draft]});
  });
  it("preserves the failed draft if repair funding fails, and pauses identical failures without another paid loop",async()=>{
    let durable=structuredClone(restored);const shortage=Error("synthetic credit shortage");
    const common={...fixture,restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async(s:ZoeAgentCheckpointState)=>{durable=structuredClone(s);},verifyCandidate:async()=>({state:"functional-repair" as const,failedStep:1})};
    await expect(runZoeProjectAgent({...common,generate:async()=>{throw shortage;}})).rejects.toBe(shortage);
    expect(durable).toMatchObject({phase:"working",nextStep:84,browserChecks:plan,stagedEdits:[draft]});
    await expect(runZoeProjectAgent({...common,restoreCheckpoint:durable,generate:async()=>({text:call("propose",{summary:"Same"})})})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
    expect(durable).toMatchObject({phase:"verification-pending",nextStep:85,browserChecks:plan,stagedEdits:[draft]});
    await expect(runZoeProjectAgent({...common,restoreCheckpoint:durable,generate:async()=>{throw Error("unexpected paid dispatch");}})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
  });
});

it("delivers a restored explicit base read before final functional plan selection, even if base text was prefetched",async()=>{
  const path="src/routes/index.tsx",source="export const Route = {};";
  const draft={path:"src/routes/wishlist.tsx",content:"export const Route = {wishlist:true};",create:true};
  const read=createZoeProjectFileTools(workspace({[path]:source})).read(path,{offset:0,length:24000});
  const digest=createHash("sha256").update(JSON.stringify([draft])).digest("hex");
  const restored:ZoeAgentCheckpointState={nextStep:24,phase:"working",functionalVerification:true,stagedEdits:[draft],
    inspected:[[path,[{start:0,end:source.length}]]],fullyReadPaths:[path],responseCorrections:0,
    observations:[{action:"candidate-intermediate-passed",arguments:{draftSha256:digest},response:{state:"passed"}},
      {action:"read",arguments:{path,offset:0,limit:24000},response:read}]};
  const original=structuredClone(restored);let durable=structuredClone(restored),builds=0;const calls:number[]=[];
  const plan=[{op:"navigate",path:"/wishlist"},{op:"assert-text",text:"Wishlist"}];
  const result=await runZoeProjectAgent({workspace:workspace({[path]:source}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:3,activePath:path},
    userRequest:"Add wishlist",conversation:[],system:"Test",contextPayloadBytes:128*1024,functionalVerification:true,
    restoreCheckpoint:restored,resumeCheckpoint:true,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    checkpoint:async(state,previous)=>{if(previous)expect(previous).toEqual(durable);durable=structuredClone(state);},
    verifyCandidate:async candidate=>{builds++;expect(candidate.browserChecks).toEqual(plan);expect(candidate.edits).toEqual([draft]);return {state:"passed"};},
    generate:async(request,step)=>{calls.push(step);const context=JSON.parse(request.user);
      expect(context.observations).toContainEqual(restored.observations[1]);
      return {text:step===24?call("functional_plan",{query:JSON.stringify(plan)}):call("propose",{summary:"Wishlist"})};}});
  expect(calls).toEqual([24,25]);expect(builds).toBe(1);expect(result.steps).toBe(26);
  expect(durable).toMatchObject({phase:"proposal-ready",stagedEdits:[draft],browserChecks:plan});expect(restored).toEqual(original);
});

it("fails closed on changed expected values, other actions, repeated corrections and stale failure evidence",async()=>{
 const {correctFailedBrowserAssertion,latestFunctionalPlanFailure,validBrowserPlanCorrections}=await import("./zoeAgentFunctionalVerification");
 const digest="a".repeat(64),plan=[{op:"navigate",path:"/"},{op:"assert-text",text:"Bag 1"}] as const;
 const next=[plan[0],{op:"assert-role",role:"link",name:"Bag 1"}] as const;
 const evidence=[{action:"candidate-functional-rejected",arguments:{draftSha256:digest},response:{reason:"BROWSER_FUNCTIONAL_STEP_FAILED",failedStep:1,step:plan[1]}}];
 expect(latestFunctionalPlanFailure(plan,evidence,digest)).toBe(1);
 expect(latestFunctionalPlanFailure(plan,evidence,"b".repeat(64))).toBeNull();
 expect(latestFunctionalPlanFailure(next,evidence,digest)).toBeNull();
 const correction=correctFailedBrowserAssertion(plan,next,1,digest,[]);
 expect(correction).not.toBeNull();expect(validBrowserPlanCorrections([correction],next)).toBe(true);
 expect(validBrowserPlanCorrections([correction,correction],next)).toBe(false);
 expect(correctFailedBrowserAssertion(plan,next,null,digest,[])).toBeNull();
 expect(correctFailedBrowserAssertion(plan,[{op:"navigate",path:"/other"},next[1]],1,digest,[])).toBeNull();
 expect(correctFailedBrowserAssertion(plan,[plan[0],{...next[1],name:"Bag 0"}],1,digest,[])).toBeNull();
 expect(correctFailedBrowserAssertion(plan,[next[1]],1,digest,[])).toBeNull();
 expect(correctFailedBrowserAssertion(plan,next,1,digest,[correction!])).toBeNull();
});

it("pauses repeated paid reads of already visible draft content while retaining exact failed plan and ordinal",async()=>{
  const {functionalVerificationEpoch}=await import("./zoeAgentFunctionalVerification");
  const path="src/routes/index.tsx",source="export const Route = {};",draft={path,content:"export const Route = {wishlist:true};",create:false};
  const plan=[{op:"navigate",path:"/"},{op:"assert-text",text:"Bag 1"}] as const;
  const digest=createHash("sha256").update(JSON.stringify([draft])).digest("hex");
  const restored:ZoeAgentCheckpointState={nextStep:96,phase:"working",functionalVerification:true,browserChecks:plan,stagedEdits:[draft],fullyReadPaths:[path],inspected:[[path,[{start:0,end:source.length}]]],observations:[{action:"candidate-functional-rejected",arguments:{draftSha256:digest,verificationEpochSha256:functionalVerificationEpoch()??undefined},response:{reason:"BROWSER_FUNCTIONAL_STEP_FAILED",failedStep:1,step:plan[1]}}],responseCorrections:0};
  let durable=structuredClone(restored);const calls:number[]=[];
  await expect(runZoeProjectAgent({workspace:workspace({[path]:source}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:3,activePath:path},userRequest:"Add wishlist",conversation:[],system:"Test",functionalVerification:true,restoreCheckpoint:restored,resumeCheckpoint:true,contextPayloadBytes:128*1024,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,checkpoint:async state=>{durable=structuredClone(state)},verifyCandidate:async()=>{throw Error("No identical verification expected")},generate:async(request,step)=>{calls.push(step);expect(JSON.parse(request.user).currentStagedSources[0].content).toBe(draft.content);return{text:call("read_staged",{path,offset:0,limit:24000})}}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{modelSteps:99,madeProgress:false}});
  expect(calls).toEqual([96,97,98]);expect(durable).toMatchObject({nextStep:99,phase:"working",stagedEdits:[draft],browserChecks:plan});
});


it("reverifies an exact failed final candidate after an epoch change before any paid step",async()=>{
  const oldEpoch=process.env.ZOEBUILD_VERIFICATION_EPOCH;
  process.env.ZOEBUILD_VERIFICATION_EPOCH="verify3-regression";
  try{
    const path="src/routes/index.tsx",source="export const Route = {};",draft={path,content:"export const Route = {cart:true};",create:false};
    const plan=[{op:"assert-text",text:"Bag 1"}] as const;
    const digest=createHash("sha256").update(JSON.stringify([draft])).digest("hex");
    const initial:ZoeAgentCheckpointState={nextStep:96,phase:"working",functionalVerification:true,browserChecks:plan,stagedEdits:[draft],fullyReadPaths:[path],inspected:[[path,[{start:0,end:source.length}]]],observations:[{action:"candidate-functional-rejected",arguments:{draftSha256:digest},response:{reason:"BROWSER_FUNCTIONAL_STEP_FAILED",failedStep:0,step:plan[0]}}],responseCorrections:0};
    let durable=structuredClone(initial),builds=0;
    const common={workspace:workspace({[path]:source}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:3,activePath:path},userRequest:"Add cart",conversation:[],system:"Test",functionalVerification:true as const,resumeCheckpoint:true,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,checkpoint:async(state:ZoeAgentCheckpointState,previous?:ZoeAgentCheckpointState)=>{expect(previous).toEqual(durable);durable=structuredClone(state);},generate:async()=>{throw Error("unexpected paid call");}};
    const result=await runZoeProjectAgent({...common,restoreCheckpoint:initial,verifyCandidate:async candidate=>{builds++;expect(candidate.browserChecks).toEqual(plan);expect(candidate.edits).toEqual([draft]);return{state:"passed"};}});
    expect(builds).toBe(1);expect(result.steps).toBe(96);expect(durable.phase).toBe("proposal-ready");expect(durable.stagedEdits).toEqual([draft]);
    durable=structuredClone(initial);builds=0;
    await expect(runZoeProjectAgent({...common,restoreCheckpoint:initial,verifyCandidate:async()=>{builds++;return{state:"functional-repair",failedStep:0};}})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
    expect(builds).toBe(1);expect(durable.phase).toBe("working");expect(durable.nextStep).toBe(96);
    expect(durable.observations.at(-1)?.arguments.verificationEpochSha256).toMatch(/^[a-f0-9]{64}$/);
  }finally{if(oldEpoch===undefined)delete process.env.ZOEBUILD_VERIFICATION_EPOCH;else process.env.ZOEBUILD_VERIFICATION_EPOCH=oldEpoch;}
});


it("diagnoses a restored pre-inspector draft before another model action and bounds unchanged syntax proposals",async()=>{
  const home="src/routes/index.tsx", source="export const Route = {};";
  const draft={path:"src/data/projects.ts",content:"export const projects = <strong>Studio</strong>;",create:true};
  const initial:ZoeAgentCheckpointState={nextStep:5,phase:"working",stagedEdits:[draft],fullyReadPaths:[home],
    inspected:[[home,[{start:0,end:source.length}]]],observations:[],responseCorrections:0};
  let durable=structuredClone(initial); const calls:number[]=[];
  await expect(runZoeProjectAgent({workspace:workspace({[home]:source}),
    project:{title:"Studio",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},
    userRequest:"Build architecture website",conversation:[],system:"Test",restoreCheckpoint:initial,resumeCheckpoint:true,
    contextPayloadBytes:128*1024,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    checkpoint:async state=>{durable=structuredClone(state);},verifyCandidate:async()=>{throw Error("Invalid syntax reached Runner");},
    generate:async(request,step)=>{calls.push(step);expect(request.user).toContain("candidate-syntax-rejected");
      expect(request.user).toContain(draft.path);return {text:call("propose",{summary:"Unchanged"})};}
  })).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{modelSteps:8,madeProgress:false}});
  expect(calls).toEqual([5,6,7]);
  expect(durable).toMatchObject({phase:"working",nextStep:8,stagedEdits:[draft]});
  expect(durable.observations.filter(item=>item.action==="candidate-syntax-rejected")).toHaveLength(1);
  expect(initial.observations).toEqual([]);
});

it("allows real syntax repair of a restored draft without spending a build on its invalid form",async()=>{
  const home="src/routes/index.tsx", source="export const Route = {};";
  const draft={path:"src/data/projects.ts",content:"export const projects = <strong>Studio</strong>;",create:true};
  const repaired={...draft,content:'export const projects = ["Studio"];'};
  const initial:ZoeAgentCheckpointState={nextStep:5,phase:"working",stagedEdits:[draft],fullyReadPaths:[home],
    inspected:[[home,[{start:0,end:source.length}]]],observations:[],responseCorrections:0};
  let durable=structuredClone(initial), builds=0;
  const result=await runZoeProjectAgent({workspace:workspace({[home]:source}),
    project:{title:"Studio",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},
    userRequest:"Build architecture website",conversation:[],system:"Test",restoreCheckpoint:initial,resumeCheckpoint:true,
    contextPayloadBytes:128*1024,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    checkpoint:async state=>{durable=structuredClone(state);},verifyCandidate:async candidate=>{
      builds++;expect(candidate.edits).toEqual([repaired]);return {state:"passed"};},
    generate:async(request,step)=>{expect(step).toBe(5);expect(request.user).toContain("candidate-syntax-rejected");
      return {text:call("propose",{summary:"Repaired",edits:[repaired]})};}
  });
  expect(result.steps).toBe(6);expect(builds).toBe(1);
  expect(durable).toMatchObject({phase:"proposal-ready",nextStep:6,stagedEdits:[repaired]});
});


it.each([false,true])("verifies changed compiler repair before a redundant-read pause or on nonboundary resume (restored=%s)",async alreadyRepaired=>{
  const home="src/routes/index.tsx",source="export const Route = {};";
  const broken={path:"src/data/projects.ts",content:"export const projects = <strong>Studio</strong>;",create:true};
  const repaired={...broken,content:'export const projects = ["Studio"];'};
  const digest=createHash("sha256").update(JSON.stringify([broken])).digest("hex");
  const plan=[{op:"assert-text",text:"Studio"}] as const;
  const initial:ZoeAgentCheckpointState={nextStep:5,phase:"working",functionalVerification:true,browserChecks:plan,
    stagedEdits:[alreadyRepaired?repaired:broken],fullyReadPaths:[home],inspected:[[home,[{start:0,end:source.length}]]],
    observations:[{action:"candidate-syntax-rejected",arguments:{draftSha256:digest},response:{diagnostics:[{path:broken.path,line:1,column:25,code:"TS1005"}]}}],responseCorrections:0};
  let durable=structuredClone(initial);const calls:number[]=[];const builds:string[]=[];
  const result=await runZoeProjectAgent({workspace:workspace({[home]:source}),project:{title:"Studio",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},
    userRequest:"Implement studio",conversation:[],system:"Test",functionalVerification:true,restoreCheckpoint:initial,resumeCheckpoint:true,
    contextPayloadBytes:128*1024,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    checkpoint:async(state,previous)=>{if(previous)expect(previous).toEqual(durable);durable=structuredClone(state);},
    verifyCandidate:async candidate=>{expect(candidate.edits).toEqual([repaired]);expect(durable.phase).toBe("verification-pending");
      builds.push(candidate.verificationPurpose??"final");if(candidate.verificationPurpose!=="intermediate")expect(candidate.browserChecks).toEqual(plan);
      return {state:"passed"};},
    generate:async(request,step)=>{calls.push(step);
      if(!alreadyRepaired&&step===5)return{text:call("stage",{edits:[repaired]})};
      if(!alreadyRepaired&&step<9){expect(request.user).toContain("changed-since-verification");return{text:call("read_staged",{path:repaired.path,limit:24000})};}
      expect(request.user).toContain("candidate-intermediate-passed");return{text:call("propose",{summary:"Verified repair"})};}
  });
  expect(builds).toEqual(["intermediate","final"]);expect(calls).toEqual(alreadyRepaired?[5]:[5,6,7,8,9]);
  expect(result.steps).toBe(alreadyRepaired?6:10);expect(durable).toMatchObject({phase:"proposal-ready",stagedEdits:[repaired],browserChecks:plan});
  expect(initial.stagedEdits).toEqual([alreadyRepaired?repaired:broken]);
});

function stalledFinalizationFixture(){
  const home="src/routes/index.tsx",source="export const Route = {};";
  const draft={path:"src/data/projects.ts",content:'export const projects = ["Studio"];',create:true};
  const digest=createHash("sha256").update(JSON.stringify([draft])).digest("hex");
  const plan=[{op:"navigate",path:"/"},{op:"assert-text",text:"Studio"}] as const;
  const read=(limit:number)=>({action:"read_staged",arguments:{path:draft.path,offset:0,limit},response:{path:draft.path,source:"staged",offset:0,content:draft.content}});
  const pass={action:"candidate-intermediate-passed",arguments:{draftSha256:digest},response:{state:"passed"}};
  const state:ZoeAgentCheckpointState={nextStep:24,phase:"working",functionalVerification:true,browserChecks:plan,
    stagedEdits:[draft],fullyReadPaths:[home],inspected:[[home,[{start:0,end:source.length}]]],responseCorrections:0,
    observations:[pass,read(8000),read(12000),read(24000)]};
  return {home,source,draft,plan,state,pass,read};
}

it("finalizes an exact stalled restored intermediate pass with the frozen functional plan before paid work",async()=>{
  const {home,source,draft,plan,state}=stalledFinalizationFixture();
  let durable=structuredClone(state),builds=0;
  const result=await runZoeProjectAgent({workspace:workspace({[home]:source}),project:{title:"Studio",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},
    userRequest:"Implement studio",conversation:[],system:"Test",functionalVerification:true,restoreCheckpoint:state,resumeCheckpoint:true,
    contextPayloadBytes:128*1024,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    checkpoint:async(s,previous)=>{expect(previous).toEqual(durable);durable=structuredClone(s);},
    verifyCandidate:async candidate=>{builds++;expect(candidate.verificationPurpose).toBeUndefined();expect(candidate.browserChecks).toEqual(plan);expect(candidate.edits).toEqual([draft]);expect(durable.phase).toBe("verification-pending");return {state:"passed"};},
    generate:async()=>{throw Error("unexpected paid dispatch");}});
  expect(builds).toBe(1);expect(result.steps).toBe(24);expect(durable).toMatchObject({phase:"proposal-ready",nextStep:24,stagedEdits:[draft],browserChecks:plan});
});

it("exhausts final verification at the read-loop guard and preserves a fresh functional rejection for authorized repair",async()=>{
  const {home,source,draft,plan,state,pass}=stalledFinalizationFixture();
  const restored={...state,observations:[pass]};let durable=structuredClone<ZoeAgentCheckpointState>(restored),builds=0;const calls:number[]=[];
  await expect(runZoeProjectAgent({workspace:workspace({[home]:source}),project:{title:"Studio",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},
    userRequest:"Implement studio",conversation:[],system:"Test",functionalVerification:true,restoreCheckpoint:restored,resumeCheckpoint:true,
    contextPayloadBytes:128*1024,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
    checkpoint:async(s,previous)=>{if(previous)expect(previous).toEqual(durable);durable=structuredClone(s);},
    verifyCandidate:async candidate=>{builds++;expect(candidate.verificationPurpose).toBeUndefined();expect(candidate.browserChecks).toEqual(plan);return {state:"functional-repair",failedStep:1};},
    generate:async(_request,step)=>{calls.push(step);return{text:call("read_staged",{path:draft.path,limit:24000})};}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:true}});
  expect(calls).toEqual([24,25,26]);expect(builds).toBe(1);expect(durable).toMatchObject({phase:"working",nextStep:27,stagedEdits:[draft],browserChecks:plan});
  expect(durable.observations.at(-1)?.action).toBe("candidate-functional-rejected");
  const {agentStalledFinalizationState}=await import("./zoeAgentFunctionalVerification");expect(agentStalledFinalizationState(durable)).toBeNull();
});

it("rejects stalled finalization for stale evidence, missing plan, changed source, fresh inspection, or a later rejection",async()=>{
  const {state,draft,pass,read}=stalledFinalizationFixture();const {agentStalledFinalizationState}=await import("./zoeAgentFunctionalVerification");
  expect(agentStalledFinalizationState(state)).toMatchObject({phase:"verification-pending",nextStep:24,browserChecks:state.browserChecks});
  for(const altered of [{...state,browserChecks:undefined},{...state,stagedEdits:[{...draft,content:"changed"}]},
    {...state,observations:[pass,read(8000)]},{...state,observations:[...state.observations,{action:"patch",arguments:{},response:{}}]},
    {...state,observations:[...state.observations,{action:"candidate-functional-rejected",arguments:pass.arguments,response:{}}]},
    {...state,observations:[pass,read(8000),read(12000),{...read(24000),response:{error:"INVALID_PATH"}}]}])expect(agentStalledFinalizationState(altered)).toBeNull();
});


it("repairs an exact rejected standalone draft with source priority rather than redundant staged reads",async()=>{
  const home="src/routes/index.tsx",path="src/functions/service.ts",original="export const Route = 1;";
  const draft={path,content:"const service = {valid:1}; export const value = service.missing;",create:true};
  const unrelated={path:"src/styles.css",content:"/* unrelated */\n".repeat(5000),create:true};
  const drafts=[draft,unrelated],digest=createHash("sha256").update(JSON.stringify([...drafts].sort((a,b)=>a.path.localeCompare(b.path)))).digest("hex");
  const observation={action:"standalone-compiler-preflight-rejected",arguments:{draftSha256:digest},response:{diagnostics:[{path,line:1,column:57,code:"TS2339"}]}};
  const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:0,stagedEdits:drafts,fullyReadPaths:[home],inspected:[[home,[{start:0,end:original.length}]]],responseCorrections:0,
    observations:[observation,{action:"read_staged",arguments:{path,offset:0,limit:24000},response:{path,offset:0,source:"staged",content:draft.content,nextOffset:null}}]};
  let durable=restored,calls=0;
  const result=await runZoeProjectAgent({workspace:workspace({[home]:original}),project:{title:"Application",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},
    userRequest:"Build the requested app",conversation:[],system:"Implement",sourceScope:"standalone-draft",contextPayloadBytes:64*1024,restoreCheckpoint:restored,resumeCheckpoint:true,
    maxSteps:2,validateCandidate:()=>null,checkpoint:async state=>{durable=state;},generate:async request=>{calls++;const context=JSON.parse(request.user);
      expect(context.observations).toContainEqual(observation);expect(context.compilerRepairSourcePages[0].content).toContain("service.missing");
      expect(context.currentStagedSources.map((x:{path:string})=>x.path)).toContain(path);expect(context.currentStagedSources.map((x:{path:string})=>x.path)).not.toContain(unrelated.path);
      return {text:call("propose",{summary:"Repair compiler error",patches:[{path,before:"service.missing",after:"service.valid"}]})};}});
  expect(calls).toBe(1);expect(result.steps).toBe(1);expect(durable.phase).toBe("working");expect(durable.observations.at(-1)?.action).toBe("standalone-draft-prepared");
  expect(durable.stagedEdits.find(x=>x.path===path)?.content).toContain("service.valid");expect(durable.stagedEdits.find(x=>x.path===unrelated.path)).toEqual(unrelated);
});

it("stops alternating redundant reads of an exact compiler-rejected draft without losing source or advancing an unpaid ordinal",async()=>{
 const home="src/routes/index.tsx",original="export const Route = 1;";
 const drafts=[{path:"src/functions/auth.ts",content:"export const auth = 1;",create:true},{path:"src/functions/inventory.ts",content:"export const stock = 2;",create:true}];
 const digest=createHash("sha256").update(JSON.stringify(drafts)).digest("hex");
 const rejection={action:"standalone-compiler-preflight-rejected",arguments:{draftSha256:digest},response:{diagnostics:drafts.map(x=>({path:x.path,code:"TS2339",line:1,column:1}))}};
 const read=(d:typeof drafts[number])=>({action:"read_staged",arguments:{path:d.path,offset:0,limit:24000},response:{path:d.path,source:"staged",offset:0,content:d.content,nextOffset:null}});
 const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:0,stagedEdits:drafts,fullyReadPaths:[home],inspected:[[home,[{start:0,end:original.length}]]],responseCorrections:0,observations:[rejection,...drafts.map(read)]};
 let durable=restored;const calls:number[]=[];
 await expect(runZoeProjectAgent({workspace:workspace({[home]:original}),project:{title:"App",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},userRequest:"Build app",conversation:[],system:"Implement",sourceScope:"standalone-draft",contextPayloadBytes:64*1024,restoreCheckpoint:restored,resumeCheckpoint:true,maxSteps:8,validateCandidate:()=>null,checkpoint:async state=>{durable=state;},generate:async(request,step)=>{
  calls.push(step);expect(JSON.parse(request.user).compilerRepairReadCoverage).toHaveLength(2);
  // A non-read action between repeats must not erase the stagnation count.
  return{text:step%2===1?call("list",{limit:10}):call("read_staged",{path:drafts[(step/2)%2]!.path,limit:24000})};
 }})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
 expect(calls).toEqual([0,1,2,3,4]);expect(durable.nextStep).toBe(5);expect(durable.stagedEdits).toEqual(drafts);
});


it("supplies current framework declarations in the initial model request and on compiler repair",async()=>{
 const home="src/routes/index.tsx",path="src/functions/a.ts",original="export const Route = 1;";
 const manifest=JSON.stringify({dependencies:{"@tanstack/react-start":"1.169.4","@tanstack/react-router":"1.170.46"}});
 const draft={path,content:'import {createServerFn} from "@tanstack/react-start";\nexport const f=createServerFn({method:"POST"})\n  .inputValidator((v:string)=>v).handler(async ({data})=>data);',create:true};
 const project={title:"App",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home};
 const saved=workspace({[home]:original,"package.json":manifest});
 const stop=new Error("test-stop-before-provider");
 const common={workspace:saved,project,userRequest:"Build app",conversation:[],system:"Implement",sourceScope:"standalone-draft" as const,contextPayloadBytes:64*1024,maxSteps:1,validateCandidate:()=>null,checkpoint:async()=>{}};
 let seen=0;
 await expect(runZoeProjectAgent({...common,generate:async request=>{seen++;expect(JSON.parse(request.user).frameworkApiReference.validatorMembers).toEqual(["validator"]);throw stop;}})).rejects.toBe(stop);
 const digest=createHash("sha256").update(JSON.stringify([draft])).digest("hex");
 const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:0,stagedEdits:[draft],fullyReadPaths:["package.json",home],inspected:[["package.json",[{start:0,end:manifest.length}]],[home,[{start:0,end:original.length}]]],responseCorrections:0,observations:[{action:"standalone-compiler-preflight-rejected",arguments:{draftSha256:digest},response:{diagnostics:[{code:"TS2339",path,line:3,column:4}]}}]};
 await expect(runZoeProjectAgent({...common,restoreCheckpoint:restored,resumeCheckpoint:true,generate:async request=>{seen++;const context=JSON.parse(request.user);expect(context.frameworkApiReference.validatorMembers).toEqual(["validator"]);expect(context.frameworkRepairSubjects[0]).toMatchObject({sourceMember:"inputValidator",observedValidatorMembers:["validator"]});throw stop;}})).rejects.toBe(stop);
 expect(seen).toBe(2);
});


it("retries an ambiguous patch using server-provided ranges, atomically preserving other files",async()=>{
 const home="src/routes/index.tsx",original="export const Route = 1;",path="src/functions/a.ts",other="src/functions/b.ts";
 const content="export const a = 1;\nexport const b = 1;\nexport const c = 1;";
 const draft={path,content,create:true}, sibling={path:other,content:"export const z = 3;",create:true};
 const drafts=[draft,sibling],sha256=createHash("sha256").update(content).digest("hex"),digest=createHash("sha256").update(JSON.stringify(drafts)).digest("hex");
 const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:0,stagedEdits:drafts,fullyReadPaths:[home],inspected:[[home,[{start:0,end:original.length}]]],responseCorrections:0,observations:[{action:"standalone-compiler-preflight-rejected",arguments:{draftSha256:digest},response:{diagnostics:[{path,code:"TS2339",line:1,column:18}]}}]};
 let durable=restored;const calls:number[]=[];
 const result=await runZoeProjectAgent({workspace:workspace({[home]:original}),project:{title:"App",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},userRequest:"Build app",conversation:[],system:"Implement",sourceScope:"standalone-draft",contextPayloadBytes:64*1024,restoreCheckpoint:restored,resumeCheckpoint:true,maxSteps:3,validateCandidate:()=>null,checkpoint:async state=>{durable=state;},generate:async(request,step)=>{
  calls.push(step);const context=JSON.parse(request.user);
  const patch={path,before:"1",after:"200",offset:-1,sha256:""};
  if(step===0)return{text:call("patch",{patches:[patch]})};
  const failure=context.observations.find((o:any)=>o.action==="patch"&&o.response?.error==="PATCH_ANCHOR_AMBIGUOUS");
  expect(failure.response).toMatchObject({path,sha256,matchingOffsets:[content.indexOf("1"),content.indexOf("1",content.indexOf("1")+1),content.lastIndexOf("1")]});
  expect(durable.stagedEdits).toEqual(drafts);
  return{text:call("propose",{summary:"Correct two exact occurrences",patches:[{...patch,offset:failure.response.matchingOffsets[2],sha256},{...patch,offset:failure.response.matchingOffsets[0],sha256}]})};
 }});
 expect(calls).toEqual([0,1]);expect(result.steps).toBe(2);expect(durable.stagedEdits).toEqual([{...draft,content:"export const a = 200;\nexport const b = 1;\nexport const c = 200;"},sibling]);expect(durable.observations.at(-1)?.action).toBe("standalone-draft-prepared");
});

it("rejects a stale sibling range without retaining any patch from the same action",async()=>{
 const home="src/routes/index.tsx",original="export const Route = 1;",path="src/functions/a.ts",other="src/functions/b.ts";
 const drafts=[{path,content:"export const a = 1;",create:true},{path:other,content:"export const b = 2;",create:true}];
 const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:0,stagedEdits:drafts,fullyReadPaths:[home],inspected:[[home,[{start:0,end:original.length}]]],responseCorrections:0,observations:[]};
 let durable=restored;const calls:number[]=[];
 await expect(runZoeProjectAgent({workspace:workspace({[home]:original}),project:{title:"App",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},userRequest:"Build app",conversation:[],system:"Implement",sourceScope:"standalone-draft",contextPayloadBytes:64*1024,restoreCheckpoint:restored,resumeCheckpoint:true,maxSteps:1,validateCandidate:()=>null,checkpoint:async state=>{durable=state;},generate:async(_request,step)=>{
  calls.push(step);return{text:call("patch",{patches:[{path,before:"1",after:"3",offset:drafts[0]!.content.indexOf("1"),sha256:createHash("sha256").update(drafts[0]!.content).digest("hex")},{path:other,before:"2",after:"4",offset:drafts[1]!.content.indexOf("2"),sha256:"0".repeat(64)}]})};
 }})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
 expect(calls).toEqual([0]);expect(durable.nextStep).toBe(1);expect(durable.stagedEdits).toEqual(drafts);expect(durable.observations.at(-1)?.response).toMatchObject({error:"PATCH_SOURCE_STALE",path:other,patchIndex:1});
});


it("repairs standalone browser-rejected source without weakening the retained verification plan",async()=>{
 const {parseStandaloneDraftVerificationPlan,readStandaloneDraftVerificationPlan}=await import("./standaloneDraftVerificationPlan");
 const home="src/routes/index.tsx",path="src/functions/service.ts",original="export const Route = 1;";
 const draft={path,content:"export const quantity = 1;",create:true};
 const raw={browserChecks:[{op:"navigate",path:"/"},{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic-id",valueColumn:"quantity",value:"17"}]};
 const plan=parseStandaloneDraftVerificationPlan(raw),draftSha256=createHash("sha256").update(JSON.stringify([draft])).digest("hex");
 const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:0,stagedEdits:[draft],fullyReadPaths:[home],inspected:[[home,[{start:0,end:original.length}]]],responseCorrections:0,observations:[{action:"standalone-browser-rejected",arguments:{draftSha256,snapshotSha256:"a".repeat(64)},response:{failedStep:2,assertion:plan.browserChecks[2],verificationPlan:plan}}]};
 let durable=restored;const calls:number[]=[];
 const result=await runZoeProjectAgent({workspace:workspace({[home]:original}),project:{title:"App",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},userRequest:"Build the application",conversation:[],system:"Implement",sourceScope:"standalone-draft",restoreCheckpoint:restored,resumeCheckpoint:true,maxSteps:2,validateCandidate:()=>null,checkpoint:async state=>{durable=state;},generate:async(_request,step)=>{
  calls.push(step);
  if(step===0)return {text:call("propose",{summary:"Repair",edits:[{...draft,content:"export const quantity = 17;"}],query:JSON.stringify({...raw,readbackChecks:[{...raw.readbackChecks[0],value:"1"}]})})};
  expect(durable.observations.at(-1)).toMatchObject({action:"propose-rejected",response:{reason:"STANDALONE_VERIFICATION_PLAN_INVALID"}});
  return {text:call("propose",{summary:"Repair with original checks"})};
 }});
 expect(result.steps).toBe(2);expect(calls).toEqual([0,1]);expect(durable.stagedEdits).toEqual([{...draft,content:"export const quantity = 17;"}]);expect(readStandaloneDraftVerificationPlan(durable)).toEqual(plan);
});


// V1: historical read coverage must never suppress a requested source page.
describe("V1 recoverable coordinated inspection",()=>{
  const schema="prisma/schema.prisma", home="src/routes/index.tsx";
  const schemaText="model Product { id String @id }";
  const source="export const stock = 13;";
  it("resumes a fully inspected checkpoint at its original ordinal and stages a real edit",async()=>{
    const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",nextStep:12,phase:"working",stagedEdits:[],
      inspected:[[schema,[{start:0,end:schemaText.length}]],[home,[{start:0,end:source.length}]]],
      fullyReadPaths:[schema,home],responseCorrections:0,observations:Array.from({length:12},()=>({action:"inspect",arguments:{paths:[schema,home]},response:{reads:[],alreadyInspectedPaths:[schema,home]}}))};
    const original=structuredClone(restored), checkpoints:ZoeAgentCheckpointState[]=[];
    const calls:number[]=[];
    const edit={path:home,content:"export const stock = 13; export const suppliers = [];",create:false};
    await runZoeProjectAgent({workspace:workspace({[schema]:schemaText,[home]:source}),sourceScope:"standalone-draft",
      project:{title:"Stockroom",stackId:"tanstack-start-v1",sourceVersion:3,activePath:home},userRequest:"Add suppliers",conversation:[],system:"Implement",
      restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async state=>{checkpoints.push(structuredClone(state));},
      validateCandidate:candidate=>{expect(candidate.edits).toEqual([edit]);expect(candidate.fullyReadPaths).toEqual([schema,home]);return null;},
      generate:async(request,step)=>{
        calls.push(step);
        if(step===12)return {text:call("inspect",{reads:[schema,home,".env"].map(path=>({path,offset:0,limit:24000}))})};
        if(step===13){
          const response=JSON.parse(request.user).observations.at(-1).response;
          expect(response.alreadyInspectedPaths).toEqual([schema,home]);
          expect(response.reads).toEqual(expect.arrayContaining([expect.objectContaining({path:schema,content:schemaText,offset:0}),expect.objectContaining({path:home,content:source,offset:0}),{path:".env",error:"INVALID_PATH"}]));
          return {text:call("stage",{edits:[edit]})};
        }
        return {text:call("propose",{summary:"Supplier scaffold"})};
      }});
    expect(calls).toEqual([12,13,14]);expect(restored).toEqual(original);
    expect(checkpoints.at(-1)?.stagedEdits).toEqual([edit]);
    expect(checkpoints.at(-1)?.fullyReadPaths).toEqual([schema,home]);
  });
  it("honors offsets, preserves the per-response limit and completes a covered replay",async()=>{
    const path="src/large.ts",text="x".repeat(100000);
    const restored:ZoeAgentCheckpointState={nextStep:12,phase:"working",stagedEdits:[],inspected:[[path,[{start:0,end:text.length}]]],fullyReadPaths:[path],responseCorrections:0,observations:[]};
    const flow=await runZoeProjectAgent({workspace:workspace({[path]:text}),project:{title:"Large",stackId:"react-vite-v1",sourceVersion:3,activePath:path},userRequest:"Inspect",conversation:[],system:"Test",
      restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async()=>{},generate:async(request,step)=>{
        if(step===12)return {text:call("inspect",{reads:[{path,offset:0,limit:24000}]})};
        const page=JSON.parse(request.user).observations.at(-1).response.reads[0];
        const offset=(step-13)*24000,end=Math.min(offset+24000,text.length);
        expect(page).toMatchObject({offset,content:text.slice(offset,end),nextOffset:end<text.length?end:null});
        if(page.nextOffset!==null)return{text:call("inspect",{reads:[{path,offset:page.nextOffset,limit:24000}]})};
        return{text:call("propose",{summary:"Inspected"})};
      }});
    expect(flow.fullyReadPaths).toEqual([path]);
  });
  it("does not grant coverage for a skipped source prefix",async()=>{
    const path="src/App.tsx",text="export const value = 1;";
    const flow=agent(workspace({[path]:text}),[call("inspect",{reads:[{path,offset:7,limit:24000}]}),call("propose",{summary:"No edits"})]);
    const result=await flow.promise;
    expect(JSON.parse(flow.requests[1]!).observations.at(-1).response).toMatchObject({remainingPaths:[path],reads:[{path,offset:7,content:text.slice(7),nextOffset:null}]});
    expect(result.fullyReadPaths).toEqual([]);
  });
  it("stops repeated inspection of source that is actually visible without increasing the paid budget",async()=>{
    const path="src/App.tsx",text="export const value = 1;";
    const calls:number[]=[];let saved:ZoeAgentCheckpointState|undefined;
    await expect(runZoeProjectAgent({workspace:workspace({[path]:text}),project:{title:"App",stackId:"react-vite-v1",sourceVersion:3,activePath:path},
      userRequest:"Edit the application",conversation:[],system:"Test",maxSteps:6,contextPayloadBytes:128*1024,
      checkpoint:async state=>{saved=structuredClone(state);},generate:async(request,step)=>{
        calls.push(step);
        if(step>0)expect(JSON.parse(request.user).observations.at(-1).response.reads[0].content).toBe(text);
        return {text:call("inspect",{reads:[{path,offset:0,limit:24000}]})};
      }})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{modelSteps:4,madeProgress:false}});
    expect(calls).toEqual([0,1,2,3]);expect(saved?.nextStep).toBe(4);
    expect(saved?.inspected).toEqual([[path,[{start:0,end:text.length}]]]);
  });
});

it("resumes the metered standalone task at ordinal 24 and implements from complete files in a compacted batch",async()=>{
  const route="src/routes/index.tsx",schema="prisma/schema.prisma",service="src/functions/inventory.functions.ts";
  const files={ [route]:"// existing route\n".repeat(2200)+"export const Route = {};", [schema]:"model Product { id String @id }\n", [service]:"export const stock = 13;" };
  const paths=[route,schema,service];
  const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",nextStep:24,phase:"working",stagedEdits:[],
    standaloneCompilerContextUserBytes:12000,inspected:paths.map(path=>[path,[{start:0,end:files[path as keyof typeof files].length}]]),
    fullyReadPaths:paths,responseCorrections:0,observations:Array.from({length:24},()=>({action:"inspect",arguments:{paths},response:{reads:[],alreadyInspectedPaths:paths}}))};
  const original=structuredClone(restored),calls:number[]=[];
  const edit={path:service,create:false,content:"export const stock = 13; export const suppliers = [];"};
  let saved:ZoeAgentCheckpointState|undefined;
  await runZoeProjectAgent({workspace:workspace(files),sourceScope:"standalone-draft",contextPayloadBytes:128*1024,
    project:{title:"Stockroom",stackId:"tanstack-start-v1",sourceVersion:3,activePath:route},userRequest:"Add supplier management",
    conversation:[{role:"assistant",content:"old discussion ".repeat(550)}],system:"Implement",
    restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async state=>{saved=structuredClone(state);},
    validateCandidate:candidate=>{expect(candidate.edits).toEqual([edit]);return null;},
    generate:async(request,step)=>{
      if(Buffer.byteLength(request.user)>12000)throw Object.assign(Error("count-only refusal"),{name:"MeteredAiJsonError",code:"AI_METERING_INPUT_CEILING_EXCEEDED"});
      calls.push(step);expect(Buffer.byteLength(request.user)).toBeLessThanOrEqual(12000);
      if(step===24)return {text:call("inspect",{reads:paths.map(path=>({path,offset:0,limit:24000}))})};
      if(step===25){
        const view=JSON.parse(request.user),latest=view.observations.at(-1).response;
        expect(latest.reads).toEqual(expect.arrayContaining([expect.objectContaining({path:schema,content:files[schema],nextOffset:null}),expect.objectContaining({path:service,content:files[service],nextOffset:null})]));
        expect(latest.remainingPaths).toContain(route);
        return {text:call("stage",{edits:[edit]})};
      }
      expect(step).toBe(26);return {text:call("propose",{summary:"Supplier module"})};
    }});
  expect(calls).toEqual([24,25,26]);expect(saved?.stagedEdits).toEqual([edit]);expect(saved?.nextStep).toBe(27);expect(restored).toEqual(original);
});


it("allows standalone exact patches from a partial source page without a scheduling countdown or whole-file model read",async()=>{
  const path="src/routes/index.tsx",anchor="export const stock = 13;",source=anchor+"\n// retained route detail\n".repeat(1500);
  const calls:number[]=[];let saved:ZoeAgentCheckpointState|undefined;
  const result=await runZoeProjectAgent({workspace:workspace({[path]:source}),sourceScope:"standalone-draft",maxSteps:3,
    project:{title:"Stockroom",stackId:"tanstack-start-v1",sourceVersion:3,activePath:path},userRequest:"Add a supplier entry",conversation:[],system:"Implement",
    checkpoint:async state=>{saved=structuredClone(state);},validateCandidate:candidate=>{
      expect(candidate.fullyReadPaths).toContain(path);
      expect(candidate.edits).toEqual([{path,create:false,content:source.replace(anchor,"export const stock = 13; export const suppliers = [];")}]);return null;
    },generate:async(request,step)=>{
      calls.push(step);const view=JSON.parse(request.user);expect(view.stepsRemaining).toBeUndefined();
      if(step===0)return{text:call("inspect",{reads:[{path,offset:0,limit:anchor.length}]})};
      if(step===1){expect(view.observations.at(-1).response.reads[0]).toMatchObject({path,content:anchor,nextOffset:anchor.length});expect(view.fullyReadPaths).not.toContain(path);
        return{text:call("patch",{patches:[{path,before:anchor,after:"export const stock = 13; export const suppliers = [];",offset:0,sha256:createHash("sha256").update(source).digest("hex")}]})};}
      return{text:call("propose",{summary:"Supplier entry"})};
    }});
  expect(calls).toEqual([0,1,2]);expect(result.fullyReadPaths).toContain(path);expect(saved?.stagedEdits[0]?.content).toContain("retained route detail");
});

it("does not retain partial exact patches or full server coverage when a sibling anchor is stale",async()=>{
  const path="src/routes/index.tsx",sibling="src/functions/inventory.functions.ts",source="export const stock = 13;\n// existing route",other="export const count = 1;";
  let saved:ZoeAgentCheckpointState|undefined;
  await runZoeProjectAgent({workspace:workspace({[path]:source,[sibling]:other}),sourceScope:"standalone-draft",maxSteps:2,
    project:{title:"Stockroom",stackId:"tanstack-start-v1",sourceVersion:3,activePath:path},userRequest:"Add supplier",conversation:[],system:"Implement",validateCandidate:()=>null,
    checkpoint:async state=>{saved=structuredClone(state);},generate:async(_request,step)=>({text:step===0?call("patch",{patches:[
      {path,before:"stock = 13",after:"stock = 14",offset:-1,sha256:""},
      {path:sibling,before:"absent anchor",after:"replacement",offset:-1,sha256:""}]}):call("propose",{summary:"No changes"})})});
  expect(saved?.stagedEdits).toEqual([]);expect(saved?.fullyReadPaths).toEqual([]);
});


describe("V1 current source-policy repair and productive continuation",()=>{
  const home="src/routes/index.tsx",source="export const stock=13;",path="src/routes/purchasing.tsx";
  const route={path,create:true,content:'import {Link,createFileRoute} from "@tanstack/react-router";\nexport const Route=createFileRoute("/purchasing")({component:()=> <a href="/">Home</a>});'};
  const service={path:"src/functions/purchasing.functions.ts",create:true,content:"export const orders=[];"};
  const state=(nextStep:number,stagedEdits:ZoeAgentCheckpointState["stagedEdits"]):ZoeAgentCheckpointState=>({sourceScope:"standalone-draft",phase:"working",nextStep,stagedEdits,
    inspected:[[home,[{start:0,end:source.length}]]],fullyReadPaths:[home],responseCorrections:0,observations:[]});
  const common={workspace:workspace({[home]:source}),sourceScope:"standalone-draft" as const,
    project:{title:"Stockroom",stackId:"tanstack-start-v1" as const,sourceVersion:3,activePath:home},userRequest:"Add purchasing",conversation:[],system:"Implement",contextPayloadBytes:128*1024};
  it("recomputes exact current source diagnostics from an old checkpoint and repairs at the original ordinal",async()=>{
    const {isTanstackEditableSource}=await import("./zoeTanstackSourcePolicy");
    const restored={...state(54,[service,route]),observations:[{action:"stage",arguments:{},response:{sourcePolicyIssues:{code:"BUILD_TANSTACK_SOURCE_UNSAFE",paths:[path]}}}]};
    let saved:ZoeAgentCheckpointState=restored;const calls:number[]=[];
    const result=await runZoeProjectAgent({...common,restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async s=>{saved=structuredClone(s);},
      validateCandidate:c=>c.edits.every(e=>isTanstackEditableSource(e.path,e.content,"standalone-draft"))?null:"BUILD_TANSTACK_SOURCE_UNSAFE",
      generate:async(request,step)=>{
        calls.push(step);const view=JSON.parse(request.user);
        if(step===54){
          expect(view.currentSourcePolicyIssueCount).toBe(1);
          expect(view.currentSourcePolicyDiagnostics).toMatchObject([{path,code:"ROOT_RELATIVE_NAVIGATION",offset:route.content.indexOf('href="/'),line:2}]);
          expect(view.sourcePolicyRepairPages[0]).toMatchObject({path,sha256:createHash("sha256").update(route.content).digest("hex")});
          expect(view.sourcePolicyRepairPages[0].content).toContain('<a href="/">Home</a>');
          return {text:call("patch",{patches:[{path,before:'<a href="/">Home</a>',after:'<Link to="/">Home</Link>',offset:-1,sha256:""}]})};
        }
        expect(view.currentSourcePolicyDiagnostics).toEqual([]);expect(view.currentSourcePolicyIssueCount).toBe(0);
        return {text:call("propose",{summary:"Purchasing"})};
      }});
    expect(calls).toEqual([54,55]);expect(result.steps).toBe(56);expect(saved.stagedEdits).toEqual([service,{...route,content:route.content.replace('<a href="/">Home</a>','<Link to="/">Home</Link>')}]);
    expect(saved.observations.at(-1)?.action).toBe("standalone-draft-prepared");
  });
  it("continues a productive slice after redundant reads but pauses the next unchanged slice",async()=>{
    const restored=state(48,[service]);let saved:ZoeAgentCheckpointState=restored;const calls:number[]=[];
    const options={...common,validateCandidate:()=>null,checkpoint:async (s:ZoeAgentCheckpointState)=>{saved=structuredClone(s);}};
    await expect(runZoeProjectAgent({...options,restoreCheckpoint:restored,resumeCheckpoint:true,
      generate:async(_request,step)=>{calls.push(step);return {text:step===48?call("stage",{edits:[route]}):call("read_staged",{path,offset:0,limit:24000})};}}))
      .rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:true,stagedFiles:2}});
    expect(calls).toEqual([48,49,50,51]);expect(saved.nextStep).toBe(52);expect(saved.stagedEdits).toEqual([service,route]);
    const checkpoint=structuredClone(saved);calls.length=0;
    await expect(runZoeProjectAgent({...options,restoreCheckpoint:checkpoint,resumeCheckpoint:true,
      generate:async(_request,step)=>{calls.push(step);return {text:call("read_staged",{path,offset:0,limit:24000})};}}))
      .rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:false,stagedFiles:2}});
    expect(calls).toEqual([52,53,54]);expect(saved.nextStep).toBe(55);expect(saved.stagedEdits).toEqual(checkpoint.stagedEdits);
  });
});


it("can submit a corrected browser sequence without changing any staged application source",async()=>{
 const {parseStandaloneDraftVerificationPlan,readStandaloneDraftVerificationPlan}=await import("./standaloneDraftVerificationPlan");
 const home="src/routes/index.tsx",path="src/functions/service.ts",original="export const Route = 1;";
 const draft={path,content:"export const quantity = 17;",create:true};
 const raw={browserChecks:[{op:"navigate",path:"/"},{op:"click",role:"button",name:"Create account"},{op:"navigate",path:"/purchasing"},{op:"assert-text",text:"Supplier saved"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic-id",valueColumn:"quantity",value:"17"}]};
 const plan=parseStandaloneDraftVerificationPlan(raw),draftSha256=createHash("sha256").update(JSON.stringify([draft])).digest("hex");
 const corrected={...raw,browserChecks:[...raw.browserChecks.slice(0,2),{op:"assert-role",role:"link",name:"Purchasing"},...raw.browserChecks.slice(2)]};
 const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:77,stagedEdits:[draft],fullyReadPaths:[home],inspected:[[home,[{start:0,end:original.length}]]],responseCorrections:0,observations:[{action:"standalone-browser-rejected",arguments:{draftSha256,snapshotSha256:"a".repeat(64),planSha256:plan.browserSha256},response:{failedStep:3,assertion:plan.browserChecks[3],verificationPlan:plan}}]};
 let durable=restored;
 const result=await runZoeProjectAgent({workspace:workspace({[home]:original}),project:{title:"App",stackId:"tanstack-start-v1",sourceVersion:3,activePath:home},userRequest:"Build the application",conversation:[],system:"Implement",sourceScope:"standalone-draft",restoreCheckpoint:restored,resumeCheckpoint:true,validateCandidate:()=>null,checkpoint:async state=>{durable=state;},generate:async(_request,step)=>{
  expect(step).toBe(77);
  return {text:call("propose",{summary:"Wait for authenticated navigation",query:JSON.stringify(corrected)})};
 }});
 expect(result.steps).toBe(78);expect(durable.stagedEdits).toEqual([draft]);
 expect(readStandaloneDraftVerificationPlan(durable)).toEqual(parseStandaloneDraftVerificationPlan(corrected));
});


it("restores a flat route with an excess parent import and exposes exact repair evidence before Runner dispatch",async()=>{
 const home="src/routes/index.tsx",source="export const Route = {};";
 const lib={path:"src/lib/commerce.ts",content:"export const catalog = [];",create:true};
 const route={path:"src/routes/products.$handle.tsx",content:'import {catalog} from "../../lib/commerce"; export const items=catalog;',create:true};
 const repaired={...route,content:route.content.replace("../../lib/commerce","../lib/commerce")};
 const initial:ZoeAgentCheckpointState={nextStep:12,phase:"working",stagedEdits:[lib,route],fullyReadPaths:[home],inspected:[[home,[{start:0,end:source.length}]]],observations:[],responseCorrections:0};
 let durable=structuredClone(initial),builds=0;
 const result=await runZoeProjectAgent({workspace:workspace({[home]:source}),project:{title:"Store",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},userRequest:"Repair store",conversation:[],system:"Test",restoreCheckpoint:initial,resumeCheckpoint:true,contextPayloadBytes:128*1024,validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
 checkpoint:async state=>{durable=structuredClone(state);},verifyCandidate:async candidate=>{builds++;expect(candidate.edits).toEqual([lib,repaired]);return {state:"passed"};},
 generate:async(request,step)=>{expect(step).toBe(12);expect(request.user).toContain("LOCAL_IMPORT_PATH");expect(request.user).toContain("Existing target: ../lib/commerce.");return{text:call("propose",{summary:"Repair route",edits:[repaired]})};}});
 expect(builds).toBe(1);expect(result.steps).toBe(13);expect(durable).toMatchObject({phase:"proposal-ready",stagedEdits:[lib,repaired]});expect(initial.stagedEdits).toEqual([lib,route]);
});

it("offers exact early syntax repair pages before a standalone compiler proposal, then continues implementation",async()=>{
  const home="src/routes/index.tsx",original="export const Route = 1;",path="src/server/inventory.server.ts";
  // A malformed nested filter near the end of a large staged file, as in
  // an early draft that has not yet submitted a standalone compiler proposal.
  const bad='where: search ? { OR: [{ items: { some: { OR: [{ sku: { contains: search } }] } } ] } : undefined,';
  const good=bad.replace('} } ]','} } } ]');
  const draft={path,content:"/*"+"x".repeat(18000)+"*/\nexport function listSales(search:string){ return query({\n"+bad+"\n}); }",create:true};
  const unrelated={path:"src/styles.css",content:"/* retained */\n".repeat(3000),create:true};
  const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:12,stagedEdits:[draft,unrelated],fullyReadPaths:[home],inspected:[[home,[{start:0,end:original.length}]]],responseCorrections:0,observations:[{action:"patch",arguments:{},response:{error:"PATCH_ANCHOR_MISSING"}}]};
  let durable=structuredClone(restored);const calls:number[]=[];
  await expect(runZoeProjectAgent({workspace:workspace({[home]:original}),project:{title:"App",stackId:"tanstack-start-v1",sourceVersion:0,activePath:home},userRequest:"Build complete app",conversation:[],system:"Implement",sourceScope:"standalone-draft",contextPayloadBytes:32*1024,restoreCheckpoint:restored,resumeCheckpoint:true,validateCandidate:()=>null,checkpoint:async state=>{durable=structuredClone(state);},generate:async(request,step)=>{
    calls.push(step);if(step===14)throw Error("fixture stops after two actions");const context=JSON.parse(request.user);
    if(step===12){
      expect(context.currentSyntaxDiagnostics[0].path).toBe(path);
      const page=context.compilerRepairSourcePages.find((p:{path:string;content:string})=>p.path===path&&p.content.includes(bad));
      expect(page).toBeDefined();expect(page.sha256).toBe(createHash("sha256").update(draft.content).digest("hex"));
      expect(draft.content.slice(page.offset,page.offset+page.content.length)).toBe(page.content);
      return {text:call("patch",{patches:[{path,before:bad,after:good,offset:page.offset+page.content.indexOf(bad),sha256:page.sha256}]})};
    }
    expect(context.currentSyntaxDiagnostics).toEqual([]);expect(context.compilerRepairSourcePages).toBeUndefined();
    return {text:call("stage",{edits:[{path:"src/server/additional.server.ts",content:"export const remaining = true;",create:true}]})};
  }})).rejects.toThrow("fixture stops after two actions");
  expect(calls).toEqual([12,13,14]);expect(durable.nextStep).toBe(14);
  expect(durable.stagedEdits.find(x=>x.path===path)?.content).toBe(draft.content.replace(bad,good));
  expect(durable.stagedEdits.find(x=>x.path===unrelated.path)).toEqual(unrelated);
  expect(durable.stagedEdits.some(x=>x.path==="src/server/additional.server.ts")).toBe(true);
  expect(durable.observations.some(x=>x.action==="standalone-draft-prepared")).toBe(false);
});

it("switches from failed exact patch and redundant inspection to a permitted complete-file repair within the same ordinal budget",async()=>{
 const home="src/routes/index.tsx",path="src/server/service.server.ts",source="export const Route = 1;";
 const draft={path,content:"export const service = ;",create:true},sibling={path:"src/server/other.server.ts",content:"export const retained = true;",create:true};
 const fixed={...draft,content:"export const service = 1;"};
 const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:0,stagedEdits:[draft,sibling],fullyReadPaths:[home],inspected:[[home,[{start:0,end:source.length}]]],responseCorrections:0,observations:[]};
 let durable=restored;const calls:number[]=[];
 await expect(runZoeProjectAgent({workspace:workspace({[home]:source}),project:{title:"App",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},userRequest:"Build complete app",conversation:[],system:"Implement",sourceScope:"standalone-draft",contextPayloadBytes:64*1024,restoreCheckpoint:restored,resumeCheckpoint:true,maxSteps:4,validateCandidate:()=>null,checkpoint:async state=>{durable=structuredClone(state);},generate:async(request,step)=>{
  calls.push(step);const context=JSON.parse(request.user);
  if(step===0)return{text:call("patch",{patches:[{path,before:"absent",after:"1",offset:-1,sha256:""}]})};
  if(step===1){expect(context.repairStrategy).toMatchObject({kind:"syntax",patchRecovery:{error:"PATCH_ANCHOR_MISSING",sourcePage:{content:draft.content}}});return{text:call("read_staged",{path,offset:0,limit:24000})};}
  if(step===2){expect(context.repairStrategy).toMatchObject({mode:"change-repair-method"});expect(durable.stagedEdits).toEqual([draft,sibling]);return{text:call("stage",{edits:[fixed]})};}
  expect(context.currentSyntaxDiagnostics).toEqual([]);expect(context.repairStrategy).toBeUndefined();
  return{text:call("stage",{edits:[{path:"src/server/remaining.server.ts",content:"export const implemented = true;",create:true}]})};
 }})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
 expect(calls).toEqual([0,1,2,3]);expect(durable.nextStep).toBe(4);expect(durable.stagedEdits).toEqual([fixed,sibling,{path:"src/server/remaining.server.ts",content:"export const implemented = true;",create:true}]);
});

it("keeps the original no-progress guard when the model ignores the repair strategy",async()=>{
 const home="src/routes/index.tsx",path="src/server/service.server.ts",source="export const Route = 1;";
 const draft={path,content:"export const service = ;",create:true};
 const restored:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:0,stagedEdits:[draft],fullyReadPaths:[home],inspected:[[home,[{start:0,end:source.length}]]],responseCorrections:0,observations:[]};
 let durable=restored;const calls:number[]=[];
 await expect(runZoeProjectAgent({workspace:workspace({[home]:source}),project:{title:"App",stackId:"tanstack-start-v1",sourceVersion:2,activePath:home},userRequest:"Build complete app",conversation:[],system:"Implement",sourceScope:"standalone-draft",contextPayloadBytes:64*1024,restoreCheckpoint:restored,resumeCheckpoint:true,maxSteps:8,validateCandidate:()=>null,checkpoint:async state=>{durable=structuredClone(state);},generate:async(request,step)=>{
  calls.push(step);if(step===2)expect(JSON.parse(request.user).repairStrategy.mode).toBe("change-repair-method");
  return{text:call("read_staged",{path,offset:0,limit:24000})};
 }})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:false}});
 expect(calls).toEqual([0,1,2]);expect(durable.nextStep).toBe(3);expect(durable.stagedEdits).toEqual([draft]);
});

describe("V15AQ durable repeated proposal rejection budget",()=>{
  const home="src/routes/terms.tsx",original='export const terms = "original";';
  const draft=(n:number)=>({path:home,create:false,content:`export const terms = "draft-${n}";`});
  const options={workspace:workspace({[home]:original}),project:{title:"Terms",stackId:"tanstack-start-v1" as const,sourceVersion:6,activePath:home},
    userRequest:"Improve Terms page spacing",conversation:[],system:"Implement"};
  const proposal=(n:number)=>call("propose",{summary:`Refine terms ${n}`,edits:[draft(n)]});
  const stage=(n:number)=>call("stage",{edits:[draft(n)]});
  const read=call("read",{path:home,limit:24000});
  const attempts=(state:ZoeAgentCheckpointState|undefined)=>state?.observations.filter(o=>o.action==="candidate-repair-attempt")??[];
  const rejected={code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:false,equivalentRejectionBudgetExhausted:true}};
  it("stops equivalent preflight rejections across slices, edits and observation compaction",async()=>{
    let saved:ZoeAgentCheckpointState|undefined;const paid:number[]=[];
    const checkpoint=async(state:ZoeAgentCheckpointState)=>{saved=structuredClone(state);};
    const common={...options,checkpoint,validateCandidate:()=>"BUILD_TANSTACK_SOURCE_UNSAFE",validateIntermediateCandidate:()=>"BUILD_TANSTACK_SOURCE_UNSAFE"};
    await expect(runZoeProjectAgent({...common,maxSteps:4,generate:async(_,step)=>{paid.push(step);return{text:[read,proposal(1),stage(2),proposal(3)][step]!};}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:true}});
    expect(attempts(saved)).toHaveLength(2);
    // Compaction of ordinary read observations cannot reset paid attempts.
    const restored={...saved!,observations:[...saved!.observations,...Array.from({length:30},()=>({action:"list",arguments:{prefix:"src/"},response:{entries:[]}}))]};
    await expect(runZoeProjectAgent({...common,maxSteps:10,restoreCheckpoint:restored,resumeCheckpoint:true,generate:async(_,step)=>{paid.push(step);return{text:step===4?stage(4):proposal(5)};}})).rejects.toMatchObject({...rejected,progress:{...rejected.progress,equivalentRejectionCategory:"candidate-validation"}});
    expect(paid).toEqual([0,1,2,3,4,5]);expect(saved?.nextStep).toBe(6);expect(saved?.phase).toBe("working");expect(saved?.stagedEdits).toEqual([draft(5)]);
    expect(attempts(saved)).toHaveLength(3);
    await expect(runZoeProjectAgent({...common,maxSteps:10,restoreCheckpoint:saved,resumeCheckpoint:true,generate:async()=>{throw Error("unexpected paid request");}})).rejects.toMatchObject(rejected);
  });
  it("stops repeated compiler evidence despite changed source and diagnostic line numbers",async()=>{
    let saved:ZoeAgentCheckpointState|undefined,builds=0;const paid:number[]=[];
    await expect(runZoeProjectAgent({...options,maxSteps:10,checkpoint:async state=>{saved=structuredClone(state);},validateCandidate:()=>null,
      generate:async(_,step)=>{paid.push(step);return{text:[read,proposal(1),stage(2),proposal(3),stage(4),proposal(5)][step]!};},
      verifyCandidate:async()=>({state:"repair",diagnostics:[{path:home,code:"TS2322",line:++builds,column:1}]})})).rejects.toMatchObject(rejected);
    expect(builds).toBe(3);expect(paid).toEqual([0,1,2,3,4,5]);expect(saved?.stagedEdits).toEqual([draft(5)]);
    expect(saved?.phase).toBe("working");expect(saved?.nextStep).toBe(6);expect(attempts(saved)).toHaveLength(3);
  });
  it("allows changed diagnostic evidence and a successful verified repair",async()=>{
    let saved:ZoeAgentCheckpointState|undefined,builds=0;
    const result=await runZoeProjectAgent({...options,maxSteps:8,checkpoint:async state=>{saved=structuredClone(state);},validateCandidate:()=>null,
      generate:async(_,step)=>({text:step===0?read:proposal(step)}),verifyCandidate:async()=>{
        builds++;return builds===4?{state:"passed"}:{state:"repair",diagnostics:[{path:home,code:builds===3?"TS2304":"TS2322",line:1,column:1}]};}});
    expect(builds).toBe(4);expect(result.steps).toBe(5);expect(saved?.phase).toBe("proposal-ready");expect(JSON.parse(result.text).edits).toEqual([draft(4)]);
  });
  it("does not turn an infrastructure pause into paid source repair or consume the rejection budget",async()=>{
    let saved:ZoeAgentCheckpointState|undefined;let paid=0;
    const common={...options,maxSteps:8,checkpoint:async(state:ZoeAgentCheckpointState)=>{saved=structuredClone(state);},validateCandidate:()=>null};
    await expect(runZoeProjectAgent({...common,generate:async(_,step)=>{paid++;return{text:step===0?read:proposal(1)};},verifyCandidate:async()=>({state:"paused"})})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
    expect(saved?.phase).toBe("verification-pending");expect(attempts(saved)).toHaveLength(0);
    const result=await runZoeProjectAgent({...common,restoreCheckpoint:saved,verifyCandidate:async()=>({state:"passed"}),generate:async()=>{throw Error("unexpected paid request");}});
    expect(paid).toBe(2);expect(JSON.parse(result.text).edits).toEqual([draft(1)]);expect(saved?.phase).toBe("proposal-ready");
  });
});


it("identifies protected patch targets and advertises the admitted page without weakening the write boundary",async()=>{
  const root="src/routes/__root.tsx",page="src/routes/terms.tsx";
  const original='export const Route = createFileRoute("/terms")({component: Terms}); function Terms(){return <main>Terms</main>}';
  const rootSource='export const Route = "protected";';
  const saved:ZoeAgentCheckpointState[]=[];
  const result=await runZoeProjectAgent({workspace:workspace({[root]:rootSource,[page]:original}),
    userRequest:"Improve the terms page",conversation:[],system:"Implement",project:{title:"Terms",stackId:"tanstack-start-v1",sourceVersion:6,activePath:page},
    maxSteps:5,checkpoint:async state=>{saved.push(state);},generate:async(request,step)=>{
      const context=JSON.parse(request.user);
      if(step===0){
        expect(context.initialInventory.entries).toEqual(expect.arrayContaining([expect.objectContaining({path:root,draftPathAllowed:false}),expect.objectContaining({path:page,draftPathAllowed:true})]));
        return {text:call("propose",{patches:[{path:root,before:"protected",after:"changed"}]})};
      }
      if(step===1){
        expect(context.observations.at(-1).response).toMatchObject({reason:"PROTECTED_DRAFT_PATH",path:root,patchIndex:0});
        expect(saved.at(-1)?.stagedEdits).toEqual([]);
        return {text:call("list",{prefix:"src/routes/",limit:20})};
      }
      if(step===2){
        expect(context.observations.at(-1).response.entries).toEqual(expect.arrayContaining([expect.objectContaining({path:root,draftPathAllowed:false}),expect.objectContaining({path:page,draftPathAllowed:true})]));
        return {text:call("read",{path:page,limit:24000})};
      }
      return {text:call("propose",{summary:"Updated terms",patches:[{path:page,before:"<main>Terms</main>",after:"<main>Updated terms</main>"}]})};
    }});
  expect(JSON.parse(result.text).edits).toEqual([{path:page,create:false,content:original.replace("<main>Terms</main>","<main>Updated terms</main>")}]);
});

describe("ordinary existing-edit final-first lifecycle",()=>{
  const path="src/routes/terms.tsx", original='export const terms = "Original";';
  const draft={path,create:false,content:'export const terms = "Updated";'};
  const other={...draft,content:'export const terms = "Alternative";'};
  const common={workspace:workspace({[path]:original}),project:{title:"Terms",stackId:"tanstack-start-v1",sourceVersion:7,activePath:path},
    userRequest:"Improve Terms layout",conversation:[],system:"Implement",preferFinalVerification:true as const,
    validateCandidate:()=>null,validateIntermediateCandidate:()=>null};
  it("does not build merely because a slice ends, then verifies an explicitly finalized exact draft once",async()=>{
    let state:ZoeAgentCheckpointState|undefined,builds=0;
    const checkpoint=async(s:ZoeAgentCheckpointState)=>{state=structuredClone(s);};
    const verifyCandidate=async(candidate:Parameters<NonNullable<Parameters<typeof runZoeProjectAgent>[0]["verifyCandidate"]>>[0])=>{
      builds++;expect(candidate.verificationPurpose).toBeUndefined();expect(candidate.edits).toEqual([draft]);
      return {state:"passed" as const};};
    await expect(runZoeProjectAgent({...common,maxSteps:2,checkpoint,verifyCandidate,
      generate:async(_,step)=>({text:step===0?call("read",{path,limit:24000}):call("stage",{edits:[draft]})})})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:true}});
    expect(builds).toBe(0);expect(state).toMatchObject({nextStep:2,phase:"working",stagedEdits:[draft]});
    const result=await runZoeProjectAgent({...common,maxSteps:5,checkpoint,verifyCandidate,restoreCheckpoint:state,resumeCheckpoint:true,
      generate:async(request,step)=>{expect(step).toBe(2);expect(request.user).toContain("completionGuidance");return {text:call("propose",{summary:"Updated Terms"})};}});
    expect(builds).toBe(1);expect(result.steps).toBe(3);expect(state).toMatchObject({nextStep:3,phase:"proposal-ready",stagedEdits:[draft]});
  });
  it("preserves a cycling draft without another build or automatic continuation",async()=>{
    let state:ZoeAgentCheckpointState|undefined;const paid:number[]=[];
    await expect(runZoeProjectAgent({...common,maxSteps:10,checkpoint:async s=>{state=structuredClone(s);},
      verifyCandidate:async()=>{throw Error("unexpected build");},generate:async(_,step)=>{
        paid.push(step);return{text:step===0?call("read",{path,limit:24000}):call("stage",{edits:[step%2===1?draft:other]})};}
    })).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:false,editConvergenceStalled:true}});
    expect(paid).toEqual([0,1,2,3,4,5]);expect(state).toMatchObject({nextStep:6,phase:"working",stagedEdits:[draft]});
  });
  it("pauses repeated unchanged stage actions across a restored slice without discarding the draft",async()=>{
    let state:ZoeAgentCheckpointState|undefined;const paid:number[]=[];
    const checkpoint=async(s:ZoeAgentCheckpointState)=>{state=structuredClone(s);};
    const generate=async(_:unknown,step:number)=>{paid.push(step);return{text:step===0?call("read",{path,limit:24000}):call("stage",{edits:[draft],summary:`Refinement ${step}`})};};
    const verifyCandidate=async()=>{throw Error("unexpected build");};
    await expect(runZoeProjectAgent({...common,maxSteps:4,checkpoint,generate,verifyCandidate})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:true}});
    expect(state).toMatchObject({nextStep:4,phase:"working",stagedEdits:[draft]});
    await expect(runZoeProjectAgent({...common,maxSteps:8,checkpoint,generate,verifyCandidate,restoreCheckpoint:state,resumeCheckpoint:true})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{madeProgress:false,editConvergenceStalled:true}});
    expect(paid).toEqual([0,1,2,3,4]);expect(state).toMatchObject({nextStep:5,phase:"working",stagedEdits:[draft]});
  });
  it("preserves real compiler repair verification at the slice boundary",async()=>{
    const rejected={path,content:'export const terms = "Broken";',create:false};
    const digest=createHash("sha256").update(JSON.stringify([rejected])).digest("hex");
    const restored:ZoeAgentCheckpointState={nextStep:1,phase:"working",stagedEdits:[rejected],fullyReadPaths:[path],inspected:[[path,[{start:0,end:original.length}]]],responseCorrections:0,
      observations:[{action:"candidate-build-rejected",arguments:{draftSha256:digest,verificationPurpose:"final"},response:{diagnostics:[{path,code:"TS2322"}]}}]};
    let state:ZoeAgentCheckpointState|undefined,builds=0;
    await expect(runZoeProjectAgent({...common,maxSteps:2,restoreCheckpoint:restored,resumeCheckpoint:true,checkpoint:async s=>{state=structuredClone(s);},
      generate:async()=>({text:call("stage",{edits:[draft]})}),verifyCandidate:async candidate=>{builds++;expect(candidate.verificationPurpose).toBe("intermediate");return {state:"passed"};}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
    expect(builds).toBe(1);expect(state).toMatchObject({phase:"working",stagedEdits:[draft]});
    expect(state?.observations.at(-1)?.action).toBe("candidate-intermediate-passed");
  });
});

describe("ordinary TanStack syntax repair with unchanged pre-existing anchors",()=>{
  it("reports exact syntax evidence before validation and repairs with a minimal patch",async()=>{
    const {prepareTanstackReviewedEdit}=await import("./zoeTanstackEditProposal");
    const path="src/components/Sections.tsx";
    const saved="export function Sections({handle}:{handle:string}){\n  return <nav><a href=\"/pages/launch-updates\">Updates</a><a href={'/collections/'+handle}>Collections</a></nav>;\n}\n";
    const brokenLine="  const tokens=html.match(/<!--[\\\\s\\\\S]*?-->|<\\\\/?[a-z][^>]*>|[^<]+/gi)||[]";
    const fixedLine="  const tokens=html.match(/<!--[\\s\\S]*?-->|<\\/?[a-z][^>]*>|[^<]+/gi)||[]";
    const broken=saved+"function safe(html:string){\n"+brokenLine+"\n  return tokens.length\n}\n";
    const fixed=broken.replace(brokenLine,fixedLine);
    const baseWorkspace=workspace({
      "src/router.tsx":"export const router = {}",
      "src/routes/__root.tsx":"export const Route = {}",
      [path]:saved,
    });
    const active=`file:${path}`;
    const ws={...baseWorkspace,activeFileId:active,entryFileId:active,openTabs:[active]} as WorkspaceStateV2;
    const validateCandidate=(candidate:Parameters<NonNullable<Parameters<typeof runZoeProjectAgent>[0]["validateCandidate"]>>[0])=>{
      try{prepareTanstackReviewedEdit({workspace:ws,baseVersion:2,summary:candidate.summary,drafts:candidate.edits,fullyInspectedPaths:candidate.fullyReadPaths});return null;}
      catch(error){return error&&typeof error==="object"&&"code" in error&&typeof error.code==="string"?error.code:"BUILD_EDIT_INVALID";}
    };
    const prompts:string[]=[];let state:ZoeAgentCheckpointState|undefined;
    const steps=[
      call("stage",{edits:[{path,content:broken,create:false}]}),
      call("propose",{summary:"Apply typography update"}),
      call("patch",{patches:[{path,before:brokenLine,after:fixedLine,offset:-1,sha256:""}]}),
      call("propose",{summary:"Typed typography update"}),
    ];
    const result=await runZoeProjectAgent({
      workspace:ws,userRequest:"Add a safe rich text helper while preserving navigation",conversation:[],system:"Implement",
      project:{title:"Myriam",stackId:"tanstack-start-v1",sourceVersion:2,activePath:path},
      checkpoint:async next=>{state=structuredClone(next);},validateCandidate,
      generate:async(request,step)=>{
        prompts.push(request.user);expect(step).toBeLessThan(steps.length);
        if(step===1){
          const view=JSON.parse(request.user) as {currentSyntaxDiagnostics:Array<{path:string;line:number;column:number;excerpt:string}>;compilerRepairSourcePages:Array<{path:string;content:string;sha256:string}>;repairStrategy:{kind:string}};
          expect(view.currentSyntaxDiagnostics[0]).toMatchObject({path,line:5,excerpt:expect.stringContaining("\\\\s")});
          expect(view.currentSyntaxDiagnostics[0]!.column).toBeGreaterThan(0);
          expect(view.compilerRepairSourcePages[0]?.content).toContain(brokenLine);
          expect(view.compilerRepairSourcePages[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
          expect(view.repairStrategy.kind).toBe("syntax");
        }
        if(step===2){
          const view=JSON.parse(request.user) as {observations:Array<{action:string;response:Record<string,unknown>}>;currentSyntaxDiagnostics:unknown[]};
          expect(view.observations.some(item=>item.action==="candidate-syntax-rejected"&&Array.isArray(item.response.sourceExcerpts))).toBe(true);
          expect(view.observations.some(item=>item.response.reason==="CANDIDATE_VALIDATION_FAILED")).toBe(false);
          expect(view.currentSyntaxDiagnostics.length).toBeGreaterThan(0);
          expect(JSON.stringify(view.observations.at(-1))).not.toContain("sourcePolicyIssues");
        }
        if(step===3){
          const view=JSON.parse(request.user) as {currentSyntaxDiagnostics:unknown[];compilerRepairSourcePages?:unknown};
          expect(view.currentSyntaxDiagnostics).toEqual([]);
          expect(view.compilerRepairSourcePages).toBeUndefined();
        }
        return {text:steps[step]!};
      },
    });
    expect(JSON.parse(result.text).edits).toEqual([{path,content:fixed,create:false}]);
    expect(result.fullyReadPaths).toContain(path);
    expect(state?.stagedEdits).toEqual([{path,content:fixed,create:false}]);
    expect(prompts).toHaveLength(4);
    expect(ws.nodes.find(node=>node.kind==="file"&&node.name==="Sections.tsx")).toMatchObject({content:saved});
  });
});
