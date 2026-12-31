import {describe,it,expect} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {runZoeProjectAgent} from "../../../tests/agentFixture";
import {agentImageObservation,retainedAgentImageEvidence,needsAgentImageIntegrationRecovery,type ZoeAgentImageIntent} from "./zoeAgentMediaIntent";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {compactZoeAgentContext} from "./zoeAgentContextWindow";
const home="src/routes/index.tsx",source="export const Route = {};";
const workspace=()=>({version:2,language:"web",nodes:[
  {id:"src",kind:"folder",name:"src",parentId:null,createdAt:1,updatedAt:1},
  {id:"routes",kind:"folder",name:"routes",parentId:"src",createdAt:1,updatedAt:1},
  {id:"home",kind:"file",name:"index.tsx",parentId:"routes",createdAt:1,updatedAt:1,content:source},
],openTabs:[],activeFileId:null,entryFileId:null,stdin:"",expanded:[],leftPct:25}) as unknown as WorkspaceStateV2;
const action=(kind:string,fields:Record<string,unknown>={})=>({text:JSON.stringify({kind,path:"",query:"",prefix:"",offset:0,limit:20,summary:"",edits:[],patches:[],reads:[],...fields})});
const intent=(id:string,prompt:string):ZoeAgentImageIntent=>({requestId:id,prompt,usage:"image-card",aspectRatio:"1:1"});
const ready=(i:ZoeAgentImageIntent)=>{const assetId=`asset_${i.requestId.replaceAll("-","")}`;return {state:"ready" as const,assetId,reference:`__zoebuild_media/v1/${assetId}/image-card-v1/${"b".repeat(64)}.webp`};};
const first=intent("00000000-0000-4000-8000-000000000001","First photo"),second=intent("00000000-0000-4000-8000-000000000002","Second photo");
const rejected={action:"model-step-rejected",arguments:{},response:{reason:"INVALID_ACTION",stagedFileCount:0}};
const legacy=(i:ZoeAgentImageIntent)=>{const o=agentImageObservation(i,ready(i));const {promptSha256:_,...args}=o.arguments;return {...o,arguments:args};};
const saved=():ZoeAgentCheckpointState=>({phase:"working",nextStep:6,stagedEdits:[],fullyReadPaths:[home],inspected:[[home,[{start:0,end:source.length}]]],
  observations:[rejected,legacy(first),legacy(second),rejected,rejected,rejected],responseCorrections:2,mediaReuse:true,mediaGeneration:true});
const common=()=>({workspace:workspace(),project:{title:"Lakay",stackId:"tanstack-start-v1",sourceVersion:1,activePath:home},userRequest:"Replace the illustrations with realistic images",conversation:[],system:"Implement the requested source change",recoverModelStep:()=>null,mediaTool:async()=>({items:[]})});

describe("durable agent image integration recovery",()=>{
  it("resumes the exact six-step failed task using its two legacy receipts, not replacement images",async()=>{
    let state=saved(),newImages=0,builds=0;const steps:number[]=[];
    const draft={path:home,create:false,content:`export const Route = {}; export const images = ["${ready(first).reference}","${ready(second).reference}"];`};
    const result=await runZoeProjectAgent({...common(),restoreCheckpoint:state,resumeCheckpoint:true,maxSteps:10,
      checkpoint:async(next,previous)=>{if(previous)expect(previous).toEqual(state);state=structuredClone(next);},
      mediaGenerate:async(i)=>{newImages++;return ready(i);},verifyCandidate:async(candidate)=>{builds++;expect(candidate.edits).toEqual([draft]);return {state:"passed"};},
      generate:async(request,step)=>{steps.push(step);const c=JSON.parse(request.user);expect(c.retainedGeneratedImages).toHaveLength(2);
        if(step===6){expect(c.mediaIntegrationRecovery).toBeTruthy();return action("media_generate",{path:"image-card",prefix:"1:1",query:"Unnecessary new photo"});}
        if(step===7){expect(c.observations.at(-1).response.code).toBe("AGENT_IMAGE_INTEGRATION_REQUIRED");return action("stage",{edits:[draft]});}
        expect(c.mediaIntegrationRecovery).toBeTruthy();
        if(step===8)return action("media_generate",{path:"image-card",prefix:"1:1",query:"Different unnecessary photo after staging"});
        expect(c.observations.at(-1).response.code).toBe("AGENT_IMAGE_INTEGRATION_REQUIRED");return action("propose",{summary:"Photos integrated"});}});
    expect(steps).toEqual([6,7,8,9]);expect(newImages).toBe(0);expect(builds).toBe(1);expect(state.phase).toBe("proposal-ready");expect(JSON.parse(result.text).edits).toEqual([draft]);
  });
  it("accepts harmless media summary, reuses an identical request and does not redispatch paid image work",async()=>{
    let state:ZoeAgentCheckpointState|undefined,dispatches=0;
    const image={path:"image-card",prefix:"1:1",query:"A real Haitian plate",summary:"A food photo"};
    await runZoeProjectAgent({...common(),maxSteps:3,checkpoint:async(next,previous)=>{if(previous)expect(previous).toEqual(state);state=structuredClone(next);},
      mediaGenerate:async(i)=>{dispatches++;expect(state?.pendingImage).toEqual(i);return ready(i);},verifyCandidate:async()=>({state:"passed"}),
      generate:async(request,step)=>{if(step<2)return action("media_generate",image);expect(JSON.parse(request.user).observations.at(-1).action).toBe("media-reuse");return action("propose",{summary:"Image created"});}});
    expect(dispatches).toBe(1);expect(retainedAgentImageEvidence(state!.observations)).toHaveLength(1);
  });
  it("preserves both receipts in a compact context and rejects forged identities or wrong profiles",()=>{
    const original=saved().observations;const evidence=retainedAgentImageEvidence(original);expect(evidence).toHaveLength(2);
    const forged={...legacy(first),response:{...ready(first),reference:ready(second).reference}};
    expect(retainedAgentImageEvidence([forged])).toEqual([]);
    const wrong={...legacy(first),response:{...ready(first),reference:ready(first).reference.replace("image-card-v1","image-hero-v1")}};
    expect(retainedAgentImageEvidence([wrong])).toEqual([]);
    expect(needsAgentImageIntegrationRecovery(original,[])).toBe(true);
    const request={system:"Implement",schemaName:"Agent",responseJsonSchema:{type:"object"},user:JSON.stringify({instruction:"Integrate",observations:[...original,{action:"read",arguments:{path:home},response:{path:home,content:"x".repeat(30000),offset:0,totalCharacters:30000,nextOffset:null}}],stagedFiles:[],retainedGeneratedImages:evidence})};
    const compact=compactZoeAgentContext(request,4000);expect(compact).not.toBeNull();expect(JSON.parse(compact!.user).retainedGeneratedImages).toEqual(evidence);
  });
  it("uses bounded correction after an existing-media failure and stops without new progress",async()=>{
    let state=saved(),calls=0;
    await expect(runZoeProjectAgent({...common(),restoreCheckpoint:state,resumeCheckpoint:true,maxSteps:12,
      checkpoint:async(next)=>{state=structuredClone(next);},mediaGenerate:async()=>{throw Error("NO_IMAGE_DISPATCH");},verifyCandidate:async()=>{throw Error("NO_VERIFY");},
      generate:async()=>{calls++;return action("media_generate",{path:"invalid",query:"bad",prefix:"9:9"});}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{modelSteps:9,madeProgress:false,retainedMediaCount:2}});
    expect(calls).toBe(3);expect(state.nextStep).toBe(9);expect(state.observations.at(-1)?.response).toMatchObject({code:"AGENT_IMAGE_ARGUMENTS_INVALID"});
  });
  it("continues a productive slice only when a genuinely new completed image exists",async()=>{
    let state:ZoeAgentCheckpointState|undefined,dispatches=0;
    await expect(runZoeProjectAgent({...common(),maxSteps:7,checkpoint:async(next,previous)=>{if(previous)expect(previous).toEqual(state);state=structuredClone(next);},
      mediaGenerate:async(i)=>{dispatches++;return ready(i);},verifyCandidate:async()=>{throw Error("NO_VERIFY");},
      generate:async(_r,step)=>step===0?action("media_generate",{path:"image-card",query:"Photo",prefix:"1:1"}):action("media_generate",{path:"bad",query:"bad",prefix:"9:9"})})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE",progress:{modelSteps:4,madeProgress:true,retainedMediaCount:1}});
    expect(dispatches).toBe(1);expect(state?.nextStep).toBe(4);
  });
  it("does not dispatch mixed media and source actions or retry unknown provider outcomes",async()=>{
    let dispatches=0,state:ZoeAgentCheckpointState|undefined;
    await runZoeProjectAgent({...common(),maxSteps:2,checkpoint:async(next)=>{state=structuredClone(next);},mediaGenerate:async(i)=>{dispatches++;return ready(i);},verifyCandidate:async()=>({state:"passed"}),generate:async(_r,step)=>step===0?action("media_generate",{path:"image-card",prefix:"1:1",query:"Photo",edits:[{path:home,create:false,content:source}]}):action("propose",{summary:"No change"})});
    expect(dispatches).toBe(0);expect(state?.observations[0]?.response).toMatchObject({code:"AGENT_ACTION_MIXED_OPERATIONS"});
    const unknown=Error("UNKNOWN_PROVIDER_OUTCOME");let modelCalls=0;
    await expect(runZoeProjectAgent({...common(),maxSteps:2,checkpoint:async(next)=>{state=structuredClone(next);},mediaGenerate:async()=>{throw unknown;},verifyCandidate:async()=>({state:"passed"}),generate:async()=>{modelCalls++;return action("media_generate",{path:"image-card",prefix:"1:1",query:"Photo"});}})).rejects.toBe(unknown);
    expect(modelCalls).toBe(1);expect(state?.phase).toBe("media-pending");expect(state?.nextStep).toBe(1);
  });
});

it("retains completed image evidence and the integration-recovery trigger after checkpoint observation pruning",async()=>{
  const initial=saved();let state:ZoeAgentCheckpointState={...initial,observations:[...initial.observations,...Array.from({length:35},()=>({action:"list",arguments:{prefix:"src/"},response:{entries:[]}})),rejected]};
  await expect(runZoeProjectAgent({...common(),restoreCheckpoint:state,resumeCheckpoint:true,maxSteps:7,validateIntermediateCandidate:()=>null,
    checkpoint:async(next)=>{state=structuredClone(next);},mediaGenerate:async()=>{throw Error("NO_NEW_IMAGE");},verifyCandidate:async()=>{throw Error("NO_VERIFY");},
    generate:async(request)=>{expect(JSON.parse(request.user).retainedGeneratedImages).toHaveLength(2);return action("list",{prefix:"src/"});}})).rejects.toMatchObject({code:"AGENT_INSPECTION_INCOMPLETE"});
  expect(retainedAgentImageEvidence(state.observations)).toHaveLength(2);expect(needsAgentImageIntegrationRecovery(state.observations,state.stagedEdits)).toBe(true);
});

describe("optional initial media admission",()=>{
  const initial=()=>({...common(),project:{...common().project,sourceVersion:0},userRequest:"Build a professional architecture studio website"});
  const image=()=>action("media_generate",{path:"image-hero",prefix:"3:2",query:"Modern architectural exterior"});
  const edit={path:home,create:false,content:"export const Route = {}; export const title = 'Architecture studio';"};
  it("consumes a declined optional image once and continues to verified source without requesting a replacement",async()=>{
    let state:ZoeAgentCheckpointState|undefined,attempts=0,verified=0;
    const result=await runZoeProjectAgent({...initial(),optionalImageGeneration:true,maxSteps:5,
      checkpoint:async(next,previous)=>{if(previous)expect(previous).toEqual(state);state=structuredClone(next);},
      mediaGenerate:async(i)=>{attempts++;expect(state?.pendingImage).toEqual(i);return {state:"not-dispatched",reason:"INSUFFICIENT_CREDITS"};},
      verifyCandidate:async(candidate)=>{verified++;expect(candidate.edits).toEqual([edit]);return {state:"passed"};},
      generate:async(request,step)=>{
        const context=JSON.parse(request.user);if(step===0)return image();
        expect(context.optionalImageDeclined).toBeTruthy();
        if(step===1)return image();
        if(step===2){expect(context.observations.at(-1).response.code).toBe("AGENT_IMAGE_ADMISSION_DECLINED");return action("read",{path:home,limit:1000});}
        if(step===3)return action("stage",{edits:[edit]});
        return action("propose",{summary:"Working website without optional generated imagery"});}});
    expect(attempts).toBe(1);expect(verified).toBe(1);expect(state?.phase).toBe("proposal-ready");
    expect(state?.pendingImage).toBeUndefined();expect(retainedAgentImageEvidence(state!.observations)).toEqual([]);
    expect(JSON.parse(result.text).edits).toEqual([edit]);
  });
  it("keeps required/legacy images and unknown outcomes pending without another model call",async()=>{
    for(const optional of [false,true]){
      let state:ZoeAgentCheckpointState|undefined,calls=0;
      await expect(runZoeProjectAgent({...initial(),...(optional?{optionalImageGeneration:true as const}:{}),maxSteps:3,
        checkpoint:async(next)=>{state=structuredClone(next);},verifyCandidate:async()=>{throw Error("NO_VERIFY");},
        mediaGenerate:async()=>optional?{state:"paused"}:{state:"not-dispatched",reason:"INSUFFICIENT_CREDITS"},
        generate:async()=>{calls++;return image();}})).rejects.toMatchObject({code:optional?"AGENT_MEDIA_PAUSED":"INSUFFICIENT_CREDITS"});
      expect(calls).toBe(1);expect(state?.phase).toBe("media-pending");expect(state?.pendingImage).toBeDefined();
    }
  });
});
