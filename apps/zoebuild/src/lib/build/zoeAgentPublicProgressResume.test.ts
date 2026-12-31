import {describe,it,expect} from "vitest";
import type {AiJsonRequest} from "@zoeskoul/ai-json";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {runZoeProjectAgent} from "../../../tests/agentFixture";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";

const workspace=()=>({version:2,language:"web",nodes:[
  {id:"src",kind:"folder",name:"src",parentId:null,createdAt:1,updatedAt:1},
  {id:"routes",kind:"folder",name:"routes",parentId:"src",createdAt:1,updatedAt:1},
  {id:"home",kind:"file",name:"index.tsx",parentId:"routes",createdAt:1,updatedAt:1,content:"export const Route = {};"},
],openTabs:[],activeFileId:null,entryFileId:null,stdin:"",expanded:[],leftPct:25}) as unknown as WorkspaceStateV2;
const draft={path:"src/components/BookingForm.tsx",create:true,content:"export function BookingForm(){return null;}"};
const call=(kind:string,data:Record<string,unknown>,modern:boolean)=>JSON.stringify({kind,path:"",query:"",prefix:"",offset:0,limit:20,summary:"",edits:[],patches:[],reads:[],...data,...(modern?{publicUpdate:"I am preparing the requested form changes."}:{})});

describe("public action commentary checkpoint contract",()=>{
  for(const modern of [false,true])it(`preserves the exact ${modern?"new":"old"} model request when interrupted and resumed`,async()=>{
    const input={workspace:workspace(),userRequest:"Add an appointment form",conversation:[],system:"Implement",
      project:{title:"Booking",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},maxSteps:4,
      ...(modern?{publicProgress:true as const}:{})};
    const saved:ZoeAgentCheckpointState[]=[];let interrupted:AiJsonRequest|undefined;
    const pause=Error("SYNTHETIC_INTERRUPTION");
    const checkpoint=async(state:ZoeAgentCheckpointState)=>{saved.push(structuredClone(state));};
    await expect(runZoeProjectAgent({...input,checkpoint,generate:async(request,step)=>{
      expect(saved.at(-1)?.nextStep).toBe(step);
      expect(saved.at(-1)?.publicProgress).toBe(modern?true:undefined);
      expect(request.system.includes("For publicUpdate,")).toBe(modern);
      if(step===0)return{text:call("read",{path:"src/routes/index.tsx",limit:24000},modern)};
      if(step===1)return{text:call("stage",{edits:[draft]},modern)};
      interrupted=request;throw pause;
    }})).rejects.toBe(pause);
    const paused=saved.at(-1)!;
    expect(paused.nextStep).toBe(2);
    expect(paused.stagedEdits).toEqual([draft]);
    let calls=0;
    const result=await runZoeProjectAgent({...input,restoreCheckpoint:paused,checkpoint,generate:async(request,step)=>{
      calls++;expect(step).toBe(2);expect(request).toEqual(interrupted);
      return{text:call("propose",{summary:"Prepared booking form"},modern)};
    }});
    expect(calls).toBe(1);expect(JSON.parse(result.text).edits).toEqual([draft]);
    expect(saved.at(-1)?.publicProgress).toBe(modern?true:undefined);
    const {publicProgress:_,...base}=input as typeof input & {publicProgress?:true};
    await expect(runZoeProjectAgent({...base,...(!modern?{publicProgress:true as const}:{}),restoreCheckpoint:paused,checkpoint,
      generate:async()=>{throw Error("UNEXPECTED_MODEL_CALL");}})).rejects.toMatchObject({code:"AGENT_INVALID_RESPONSE"});
  });
});
