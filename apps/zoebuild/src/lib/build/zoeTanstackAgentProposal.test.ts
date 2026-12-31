vi.mock("./zoeProjectAgentLoop",async(importOriginal)=>{
  const original=await importOriginal<typeof import("./zoeProjectAgentLoop")>();
  const {createProjectAgent}=await import("@zoeskoul/ai-core/buildAgent");
  return {...original,...createProjectAgent(await import("./zoeProjectAgentPorts"))};
});
import {healthHttpEvidence} from "@zoeskoul/build-executor-contracts";
import { afterEach, beforeEach, vi, describe, expect, it } from "vitest";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { buildZoeCapabilityEvidence } from "./zoeCapabilityEvidence";
import { generateTanstackAgentProposal } from "./zoeTanstackAgentProposal";

// Unit fixtures choose their own receipt policy; never inherit a running editor's flags.
beforeEach(()=>{vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","0");});
afterEach(()=>{vi.unstubAllEnvs();});

function fixture(files: Record<string,string>): WorkspaceStateV2 {
  const nodes: Record<string,unknown>[] = [];
  const folders = new Map<string,string>();
  for (const [path,content] of Object.entries(files)) {
    const bits=path.split("/");let parentId:string|null=null;
    for (let i=0;i<bits.length-1;i++) {
      const key=bits.slice(0,i+1).join("/");
      if (!folders.has(key)) { const id=`folder:${key}`;folders.set(key,id);
        nodes.push({id,kind:"folder",name:bits[i],parentId,createdAt:1,updatedAt:1}); }
      parentId=folders.get(key)!;
    }
    nodes.push({id:`file:${path}`,kind:"file",name:bits.at(-1),parentId,content,createdAt:1,updatedAt:1});
  }
  const activeFileId="file:src/routes/index.tsx";
  return {version:2,language:"web",nodes,activeFileId,entryFileId:activeFileId,
    openTabs:[activeFileId],expanded:["folder:src"],stdin:"",leftPct:25} as unknown as WorkspaceStateV2;
}
const page=(url:string,s:string)=>`import {createFileRoute} from '@tanstack/react-router'; export const Route = createFileRoute('${url}')({component:()=> <main>${s}</main>});`;
const workspace=()=>fixture({
  "src/router.tsx":"export const router = {}",
  "src/routes/__root.tsx":"export const Route = {}",
  "src/routes/index.tsx":page("/","Home"),
  "src/components/Header.tsx":"export const Header = () => <header>Old</header>",
  "src/server/checkout.server.ts":"export const secret = 'sensitive'",
});
const project={title:"Test",stackId:"tanstack-start-v1",sourceVersion:8,activePath:"src/routes/index.tsx"};
function action(edits:unknown[],summary="Updated home") {
  return JSON.stringify({kind:"propose",path:"",query:"",prefix:"",offset:0,limit:0,
    summary,edits,patches:[],reads:[]});
}

describe("P3B7E4B2E TanStack metered proposal handoff",()=>{
  it("proposes only server-inspected source with server-derived hashes and no save",async()=>{
    let calls=0;
    const w=workspace();
    const original=(w.nodes.find(n=>n.kind==="file" && n.name==="index.tsx") as {content:string}).content;
    const result=await generateTanstackAgentProposal({workspace:w,project,userRequest:"Update home",
      requestedPage:"/",conversation:[],system:"Safe TanStack edits only",generate:async()=>{
        calls++;
        return {text:action([{path:"src/routes/index.tsx",content:page("/","New"),create:false,
          beforeSha256:"a".repeat(64),buildVerification:{state:"passed"}}])};
      }});
    expect(calls).toBe(1);
    expect(result.kind).toBe("proposal");
    if(result.kind!=="proposal") return;
    expect(result.proposal.baseVersion).toBe(8);
    expect(result.proposal.edits).toHaveLength(1);
    expect(result.proposal.edits[0]?.beforeSha256).not.toBe("a".repeat(64));
    expect(result.proposal.buildVerification).toBeUndefined();
    expect((w.nodes.find(n=>n.kind==="file" && n.name==="index.tsx") as {content:string}).content).toBe(original);
  });
  it("passes server-derived capability evidence into the agent model request",async()=>{
    const capabilityEvidence=buildZoeCapabilityEvidence({
      project:{stackId:project.stackId,status:"draft",sourceVersion:project.sourceVersion},
      publishEnabled:true,aiEditAllowed:true,commerceLookup:"failed",commerceStorePresent:false,
      connections:[],routes:[],runtimeProviders:[],
    });
    let calls=0;
    const result=await generateTanstackAgentProposal({workspace:workspace(),project,
      userRequest:"Can you publish?",conversation:[],requestedPage:null,system:"Safe",
      capabilityEvidence,generate:async(request)=>{
        calls++;
        expect(JSON.parse(request.user).capabilityEvidence).toEqual(capabilityEvidence);
        return{text:action([],"Worker publishing is not available")};
      }});
    expect(calls).toBe(1);
    expect(result.kind).toBe("clarification");
  });
  it("preflights private pages and wrong stack without a paid model call",async()=>{
    let calls=0;
    const input={workspace:workspace(),project,userRequest:"Edit",conversation:[] as string[],
      system:"Safe",generate:async()=>{calls++;return{text:action([])}}};
    await expect(generateTanstackAgentProposal({...input,requestedPage:"/api/payments"})).rejects.toThrow();
    await expect(generateTanstackAgentProposal({...input,requestedPage:"/$id"})).rejects.toThrow();
    await expect(generateTanstackAgentProposal({...input,requestedPage:null,
      project:{...project,stackId:"react-vite-v1"}})).rejects.toThrow();
    expect(calls).toBe(0);
  });
  it("rejects edits to non-inspected files and protected server code",async()=>{
    const input={workspace:workspace(),project,userRequest:"Edit",conversation:[] as string[],
      system:"Safe",requestedPage:null};
    await expect(generateTanstackAgentProposal({...input,generate:async()=>({text:action([
      {path:"src/server/checkout.server.ts",content:"changed",create:false}])})})).rejects.toThrow();
  });
  it("produces a non-mutating clarification for a finished no-edit agent call",async()=>{
    const result=await generateTanstackAgentProposal({workspace:workspace(),project,userRequest:"Maybe",
      conversation:[],requestedPage:null,system:"Safe",
      generate:async()=>({text:action([],"Which section should I update?")})});
    expect(result).toMatchObject({kind:"clarification",clarification:"Which section should I update?"});
  });
  it("requires an actual valid edit to the requested route",async()=>{
    await expect(generateTanstackAgentProposal({workspace:workspace(),project,userRequest:"Add Contact",
      conversation:[],requestedPage:"/contact",system:"Safe",
      generate:async()=>({text:action([{path:"src/routes/index.tsx",content:page("/","Changed"),create:false}])})})).rejects.toThrow();
  });
});


describe("AI3B authoritative candidate correction",()=>{
  it("lets the agent correct a rejected source proposal using the same metered step loop",async()=>{
    const w=workspace();const before=JSON.stringify(w);let calls=0;
    const result=await generateTanstackAgentProposal({workspace:w,project,userRequest:"Create an interactive game",
      conversation:[],requestedPage:null,system:"Implement the requested behavior",generate:async request=>{
        calls++;
        if(calls===1)return {text:action([{path:"src/server/game.ts",content:"export const score=0",create:true}])};
        expect(JSON.parse(request.user).observations.at(-1).response).toMatchObject({reason:"CANDIDATE_VALIDATION_FAILED",code:"BUILD_TANSTACK_SOURCE_UNSAFE"});
        expect(JSON.parse(request.user).stagedPaths).toEqual([]);
        return {text:action([{path:"src/lib/game.ts",content:"export const increase=(score:number)=>score+1;",create:true},
          {path:"src/routes/index.tsx",content:page("/","Play"),create:false}],"Game logic")};
      }});
    expect(calls).toBe(2);
    expect(result.kind).toBe("proposal");
    if(result.kind!=="proposal")return;
    expect(result.proposal.edits.map(e=>e.path)).toEqual(["src/lib/game.ts","src/routes/index.tsx"]);
    expect(result.proposal.buildVerification).toBeUndefined();
    expect(JSON.stringify(w)).toBe(before);
  });
});


describe("V1 existing TanStack verifier inside the agent",()=>{
  it("returns only the repaired server-validated candidate and actual compiler receipt",async()=>{
    type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
    const w=workspace(),before=JSON.stringify(w),saved:State[]=[];
    const route="src/routes/index.tsx";let calls=0,builds=0;
    const result=await generateTanstackAgentProposal({workspace:w,project,userRequest:"Build the home page",
      conversation:[],requestedPage:"/",system:"Implement",checkpoint:async state=>{saved.push(state);},
      generate:async request=>{calls++;if(calls===2)expect(JSON.parse(request.user).observations.at(-1).response.diagnostics[0].code).toBe("TS2322");
        return{text:action([{path:route,content:page("/",calls===1?"First":"Repaired"),create:false}])};},
      verifyBuild:async proposal=>{
        builds++;expect(saved.at(-1)?.phase).toBe("verification-pending");
        expect(proposal.edits[0]?.content).toContain(builds===1?"First":"Repaired");
        const artifactSha256="b".repeat(64);
        const receipt={verificationId:"fixture",sourceVersion:project.sourceVersion,snapshotSha256:"a".repeat(64),capacitySource:null,browser:"not-run" as const};
        return builds===1?{...receipt,state:"failed",reason:"runner-build-rejected",artifactSha256:null,buildDiagnostic:{stage:"build",category:"nonzero-exit",exitCode:2,oomKilled:false,timedOut:false,logProbe:"available",compilerDiagnostics:[{code:"TS2322",path:route,line:1,column:1}]}}:
          {...receipt,state:"passed",reason:"runner-passed",artifactSha256,browser:"smoke-passed" as const,runtimeSmoke:{state:"passed" as const,artifactSha256,homeStatus:200 as const,healthStatus:200 as const,verifiedClientAssets:2 as const,browserSmoke:"passed" as const}};
      }});
    expect(calls).toBe(2);expect(builds).toBe(2);expect(saved.at(-1)?.phase).toBe("proposal-ready");
    expect(result).toMatchObject({kind:"proposal",proposal:{buildVerification:{state:"passed",browser:"smoke-passed"}}});
    expect(JSON.stringify(w)).toBe(before);
  });
});

it("returns actual runtime evidence to the same agent and preserves its working candidate on funding interruption",async()=>{
  type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
  const w=workspace(),before=JSON.stringify(w),saved:State[]=[];
  const route="src/routes/index.tsx",artifactSha256="b".repeat(64);
  let calls=0,builds=0;
  const shortage=Error("INSUFFICIENT_CREDITS");
  const input={workspace:w,project,userRequest:"Build the home page",conversation:[],requestedPage:"/",system:"Implement",
    requireRuntimeReceipt:true,checkpoint:async(state:State)=>{saved.push(state);},
    verifyBuild:async()=>{
      builds++;
      const receipt={verificationId:"fixture",sourceVersion:project.sourceVersion,snapshotSha256:"a".repeat(64),capacitySource:null,browser:"not-run" as const,artifactSha256};
      return builds===1?{...receipt,state:"failed" as const,reason:"runner-runtime-rejected" as const,runtimeSmoke:{state:"failed" as const,artifactSha256,stage:"ssr" as const,homeStatus:500 as const}}:
        {...receipt,state:"passed" as const,reason:"runner-passed" as const,browser:"smoke-passed" as const,runtimeSmoke:{state:"passed" as const,artifactSha256,homeStatus:200 as const,healthStatus:200 as const,verifiedClientAssets:2 as const,browserSmoke:"passed" as const}};
    }};
  await expect(generateTanstackAgentProposal({...input,generate:async(request)=>{
    calls++;if(calls===1)return{text:action([{path:route,content:page("/","First"),create:false}])};
    expect(JSON.parse(request.user).observations.at(-1).response.diagnostic).toEqual({code:"SSR_HTTP_500",route:"/",status:500});throw shortage;
  }})).rejects.toBe(shortage);
  expect(saved.at(-1)).toMatchObject({phase:"working",nextStep:1,stagedEdits:[{path:route,content:page("/","First")}]});
  const result=await generateTanstackAgentProposal({...input,restoreCheckpoint:saved.at(-1),generate:async(request,step)=>{
    expect(step).toBe(1);expect(JSON.parse(request.user).observations.at(-1).action).toBe("candidate-runtime-rejected");
    return{text:action([{path:route,content:page("/","Repaired"),create:false}])};
  }});
  expect(builds).toBe(2);expect(saved.at(-1)?.phase).toBe("proposal-ready");
  expect(result).toMatchObject({kind:"proposal",proposal:{buildVerification:{state:"passed",browser:"smoke-passed",message:expect.stringContaining("home-page browser smoke passed")}}});
  expect(JSON.stringify(w)).toBe(before);
});

it("returns bounded browser evidence to the same agent and preserves its working candidate on funding interruption",async()=>{
  type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
  const w=workspace(),before=JSON.stringify(w),saved:State[]=[];
  const route="src/routes/index.tsx",artifactSha256="b".repeat(64);
  let calls=0,builds=0;
  const shortage=Error("INSUFFICIENT_CREDITS");
  const input={workspace:w,project,userRequest:"Build the home page",conversation:[],requestedPage:"/",system:"Implement",
    requireRuntimeReceipt:true,checkpoint:async(state:State)=>{saved.push(state);},
    verifyBuild:async()=>{
      builds++;
      const receipt={verificationId:"fixture",sourceVersion:project.sourceVersion,snapshotSha256:"a".repeat(64),capacitySource:null,artifactSha256};
      return builds===1?{...receipt,state:"failed" as const,reason:"runner-runtime-rejected" as const,browser:"smoke-failed" as const,runtimeSmoke:{state:"failed" as const,artifactSha256,stage:"browser" as const,browserDiagnostic:"BROWSER_PAGE_EXCEPTION" as const}}:
        {...receipt,state:"passed" as const,reason:"runner-passed" as const,browser:"smoke-passed" as const,runtimeSmoke:{state:"passed" as const,artifactSha256,homeStatus:200 as const,healthStatus:200 as const,verifiedClientAssets:2 as const,browserSmoke:"passed" as const}};
    }};
  await expect(generateTanstackAgentProposal({...input,generate:async(request)=>{
    calls++;if(calls===1)return{text:action([{path:route,content:page("/","First"),create:false}])};
    expect(JSON.parse(request.user).observations.at(-1).response.diagnostic).toEqual({code:"BROWSER_PAGE_EXCEPTION",route:"/"});throw shortage;
  }})).rejects.toBe(shortage);
  expect(saved.at(-1)).toMatchObject({phase:"working",nextStep:1,stagedEdits:[{path:route,content:page("/","First")}]});
  const result=await generateTanstackAgentProposal({...input,restoreCheckpoint:saved.at(-1),generate:async(request,step)=>{
    expect(step).toBe(1);expect(JSON.parse(request.user).observations.at(-1).action).toBe("candidate-browser-rejected");
    return{text:action([{path:route,content:page("/","Repaired"),create:false}])};
  }});
  expect(builds).toBe(2);expect(saved.at(-1)?.phase).toBe("proposal-ready");
  expect(result).toMatchObject({kind:"proposal",proposal:{buildVerification:{state:"passed",browser:"smoke-passed",message:expect.stringContaining("home-page browser smoke passed")}}});
  expect(JSON.stringify(w)).toBe(before);
});

it.each(["transport","platform-contract","browser-resource"] as const)("retains %s and resumes its same candidate without a model call",async(failureKind)=>{
  vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","1");
  type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
  const saved:State[]=[];let calls=0;
  const base={workspace:workspace(),project,userRequest:"Edit home",conversation:[],requestedPage:"/",system:"Implement",checkpoint:async(state:State)=>{saved.push(structuredClone(state));}};
  const common={verificationId:"11111111-1111-4111-8111-111111111111",sourceVersion:project.sourceVersion,snapshotSha256:"a".repeat(64),capacitySource:null,browser:"not-run" as const};
  await expect(generateTanstackAgentProposal({...base,generate:async()=>{calls++;return{text:action([{path:"src/routes/index.tsx",content:page("/","/media/hero.jpg?q="),create:false}])};},
    verifyBuild:async()=>failureKind==="browser-resource"?{...common,state:"not-run",reason:"runner-runtime-unverified",artifactSha256:"b".repeat(64),runtimeSmoke:{state:"failed",stage:"browser",artifactSha256:"b".repeat(64),browserDiagnostic:"BROWSER_RESOURCE_UNAVAILABLE"}}:failureKind==="transport"?{...common,state:"not-run",reason:"runner-transport",artifactSha256:null}:
      {...common,state:"not-run",reason:"runner-runtime-unverified",artifactSha256:"b".repeat(64),runtimeSmoke:{state:"failed",stage:"health",artifactSha256:"b".repeat(64),healthDiagnostic:"HEALTH_ENDPOINT_STATUS",healthHttp:healthHttpEvidence(406,"application/json",null)}}})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
  const paused=saved.at(-1)!;expect(paused.verificationInterruption).toEqual({...(failureKind==="transport"?{}:{policySha256:expect.stringMatching(/^[a-f0-9]{64}$/)}),verificationId:common.verificationId,failureKind,reason:failureKind==="transport"?"runner-transport":"runner-runtime-unverified",verifierState:"not-run"});
  expect(paused.stagedEdits).toEqual(saved.at(-2)!.stagedEdits);expect(paused.nextStep).toBe(saved.at(-2)!.nextStep);
  const result=await generateTanstackAgentProposal({...base,restoreCheckpoint:paused,resumeCheckpoint:true,verificationOnly:true,generate:async()=>{throw Error("unexpected provider call");},
    verifyBuild:async()=>({...common,state:"passed",reason:"runner-passed",artifactSha256:"b".repeat(64),browser:"smoke-passed",runtimeSmoke:{state:"passed",artifactSha256:"b".repeat(64),homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"}})});
  expect(calls).toBe(1);expect(result.kind).toBe("proposal");expect(saved.at(-1)?.verificationInterruption).toBeUndefined();
});

it("retains bounded automatic verification retry state without changing the candidate",async()=>{
  vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","1");
  type State=import("./zoeAgentCheckpointState").ZoeAgentCheckpointState;
  const saved:State[]=[];const id="11111111-1111-4111-8111-111111111111";
  await expect(generateTanstackAgentProposal({workspace:workspace(),project,userRequest:"Edit home",conversation:[],requestedPage:"/",system:"Implement",checkpoint:async(state:State)=>{saved.push(structuredClone(state));},
    generate:async()=>({text:action([{path:"src/routes/index.tsx",content:page("/","New"),create:false}])}),verifyBuild:async()=>({verificationId:id,sourceVersion:project.sourceVersion,snapshotSha256:"a".repeat(64),capacitySource:"runner-unavailable",browser:"not-run",state:"not-run",reason:"capacity",artifactSha256:null,recovery:{verificationId:id,attempt:3,maxAttempts:3,nextEligibleAt:null,deadlineAt:20_000,classification:"temporary-capacity"}})})).rejects.toMatchObject({code:"AGENT_BUILD_PAUSED"});
  expect(saved.at(-1)?.verificationInterruption).toEqual({failureKind:"capacity",verificationId:id,reason:"capacity",verifierState:"not-run",attempt:3,maxAttempts:3,nextEligibleAt:null,deadlineAt:20_000});
  expect(saved.at(-1)?.stagedEdits).toEqual(saved.at(-2)?.stagedEdits);
});
