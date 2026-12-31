import {describe,it,expect,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {runZoeProjectAgent,zoeProjectAgentResponseSchema,readZoeProjectAgentActivityAction} from "../../../tests/agentFixture";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const workspace={version:2,language:"web",nodes:[{id:"src",kind:"folder",name:"src",parentId:null,createdAt:1,updatedAt:1},{id:"routes",kind:"folder",name:"routes",parentId:"src",createdAt:1,updatedAt:1},{id:"home",kind:"file",name:"index.tsx",parentId:"routes",createdAt:1,updatedAt:1,content:"export const Route = {};"}],openTabs:[],activeFileId:null,entryFileId:null,stdin:"",expanded:[],leftPct:25} as unknown as WorkspaceStateV2;
const action=(path:string)=>({text:JSON.stringify({kind:"database_schema",path,query:"",prefix:"",offset:0,limit:0,summary:"",edits:[],patches:[],reads:[]})});
describe("schema-only tool in the existing metered agent",()=>{
 it("does not change the legacy model schema",()=>{expect(zoeProjectAgentResponseSchema(true,true,true,true,true).properties.kind.enum).not.toContain("database_schema");expect(zoeProjectAgentResponseSchema(true,true,true,true,true,true).properties.kind.enum).toContain("database_schema");expect(readZoeProjectAgentActivityAction(action("").text,false,false,false)).toBeUndefined();expect(readZoeProjectAgentActivityAction(action("").text,false,false,false,false,false,true)).toEqual({action:"database_schema"});});
 it("requires observed tables and freezes the binding before the first model step",async()=>{
  const read=vi.fn(async(path:string)=>path===""?{tables:[{name:"Products",readable:true}],truncated:false}:{table:path,columns:[{name:"name",type:"text",preview:true}],columnsTruncated:false});
  const binding="a".repeat(64),port={binding,read};let saved:ZoeAgentCheckpointState|undefined;
  const common={workspace,userRequest:"Inspect the database for the product form",conversation:[],system:"Implement",project:{title:"Shop",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},maxSteps:6,verifyCandidate:async()=>({state:"passed" as const}),checkpoint:async(state:ZoeAgentCheckpointState)=>{saved=structuredClone(state);}};
  const pause=Error("SYNTHETIC_STOP");
  await expect(runZoeProjectAgent({...common,databaseSchema:port,generate:async(request,step)=>{if(step===0){expect(saved?.databaseSchemaBinding).toBe(binding);expect(saved?.nextStep).toBe(0);return action("Products");}if(step===1)return action("");if(step===2)return action("Products");if(step===3){expect(request.user).toContain("Products");return action("Products");}throw pause;}})).rejects.toBe(pause);
  expect(read.mock.calls).toEqual([[""],["Products"]]);expect(saved?.nextStep).toBe(4);expect(JSON.stringify(saved?.observations)).toContain("DATABASE_SCHEMA_TABLE_UNOBSERVED");expect(JSON.stringify(saved?.observations)).toContain("DATABASE_SCHEMA_ALREADY_OBSERVED");
  const generate=vi.fn(async()=>{throw Error("UNEXPECTED_MODEL_CALL");});
  await expect(runZoeProjectAgent({...common,restoreCheckpoint:saved!,databaseSchema:{...port,binding:"b".repeat(64)},generate})).rejects.toMatchObject({code:"AGENT_INVALID_RESPONSE"});expect(generate).not.toHaveBeenCalled();
  const {databaseSchemaBinding:_,...legacy}=saved!;
  await expect(runZoeProjectAgent({...common,restoreCheckpoint:legacy,databaseSchema:port,generate})).rejects.toMatchObject({code:"AGENT_INVALID_RESPONSE"});expect(generate).not.toHaveBeenCalled();
 });
});

it("completes a schema inspection without verifying or changing source and replays the retained result",async()=>{
 const read=vi.fn(async()=>({tables:[{name:"Products",readable:true}],truncated:false}));
 const verifyCandidate=vi.fn(async()=>({state:"passed" as const}));
 let saved:ZoeAgentCheckpointState|undefined;
 const common={workspace,userRequest:"List the tables in my development database",conversation:[],system:"Inspect",project:{title:"Shop",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},maxSteps:6,verifyCandidate,functionalVerification:true as const,databaseSchema:{binding:"a".repeat(64),read},checkpoint:async(state:ZoeAgentCheckpointState)=>{saved=structuredClone(state);}};
 const complete={text:JSON.stringify({kind:"propose",path:"",query:"database-schema-result",prefix:"",offset:0,limit:0,summary:"",edits:[],patches:[],reads:[]})};
 const outcome=await runZoeProjectAgent({...common,generate:async(_request,step)=>step===0?action(""):complete});
 expect(outcome.databaseInspection).toBe("Development database: 1 observed table. Products. No records or source files changed.");
 expect(JSON.parse(outcome.text).edits).toEqual([]);expect(saved?.phase).toBe("proposal-ready");expect(saved?.stagedEdits).toEqual([]);expect(saved?.nextStep).toBe(2);
 const generate=vi.fn(async()=>{throw Error("UNEXPECTED_MODEL_CALL");});
 const replay=await runZoeProjectAgent({...common,restoreCheckpoint:saved!,resumeCheckpoint:true,generate});
 expect(replay.databaseInspection).toBe(outcome.databaseInspection);expect(generate).not.toHaveBeenCalled();expect(verifyCandidate).not.toHaveBeenCalled();expect(read).toHaveBeenCalledTimes(1);
});
