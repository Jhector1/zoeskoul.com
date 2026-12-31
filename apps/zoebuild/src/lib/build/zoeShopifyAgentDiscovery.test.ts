import {describe,it,expect,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {runZoeProjectAgent} from "../../../tests/agentFixture";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const workspace={version:2,language:"web",nodes:[{id:"src",kind:"folder",name:"src",parentId:null,createdAt:1,updatedAt:1},{id:"routes",kind:"folder",name:"routes",parentId:"src",createdAt:1,updatedAt:1},{id:"home",kind:"file",name:"index.tsx",parentId:"routes",createdAt:1,updatedAt:1,content:"export const Route = {};"}],openTabs:[],activeFileId:null,entryFileId:null,stdin:"",expanded:[],leftPct:25} as unknown as WorkspaceStateV2;
const call=(path:string,query="")=>({text:JSON.stringify({kind:"shopify_discover",path,query,prefix:"",offset:0,limit:5,summary:"",edits:[],patches:[],reads:[]})});
describe("Shopify discovery in the canonical checkpointed agent",()=>{
 it("retains discovered metadata and rejects a different provider binding on resume",async()=>{
  const read=vi.fn(async(_action:Readonly<{path:string;query:string}>)=>({nodes:[{type:"size_guide"}],nextCursor:"next"}));
  const binding="a".repeat(64),port={binding,read};let saved:ZoeAgentCheckpointState|undefined;
  const common={workspace,userRequest:"Build a Shopify size guide",conversation:[],system:"Implement",project:{title:"Shop",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},maxSteps:5,verifyCandidate:async()=>({state:"passed" as const}),checkpoint:async(state:ZoeAgentCheckpointState)=>{saved=structuredClone(state);}};
  const pause=Error("SYNTHETIC_STOP");
  await expect(runZoeProjectAgent({...common,shopifyDiscovery:port,generate:async(request,step)=>{expect(request.responseJsonSchema).toBeDefined();if(step===0)return call("definitions.list");if(step===1)return call("definitions.list","unobserved");if(step===2)return call("definitions.list");throw pause;}})).rejects.toBe(pause);
  expect(read).toHaveBeenCalledTimes(1);expect(saved?.shopifyDiscoveryBinding).toBe(binding);expect(saved?.nextStep).toBe(3);expect(JSON.stringify(saved?.observations)).toContain("size_guide");expect(JSON.stringify(saved?.observations)).toContain("SHOPIFY_DISCOVERY_CURSOR_UNOBSERVED");
  const previous=saved!;const generate=vi.fn(async()=>{throw Error("UNEXPECTED_MODEL_CALL");});
  await expect(runZoeProjectAgent({...common,restoreCheckpoint:previous,shopifyDiscovery:{...port,binding:"b".repeat(64)},generate})).rejects.toMatchObject({code:"AGENT_INVALID_RESPONSE"});expect(generate).not.toHaveBeenCalled();
  await expect(runZoeProjectAgent({...common,restoreCheckpoint:previous,shopifyDiscovery:port,generate:async(request,step)=>{if(step!==3)throw pause;expect(request.user).toContain("size_guide");return call("definitions.list","next");}})).rejects.toBe(pause);
  expect(read).toHaveBeenCalledTimes(2);expect(read.mock.calls[1]?.[0]).toEqual({path:"definitions.list",query:"next"});
 });
});


describe("Shopify merchant approval in the existing durable agent",()=>{
 it("pauses after one paid response, preserves the exact proposal, and only resumes after receipt",async()=>{
  const write={method:"definitions.create" as const,shop:"example.myshopify.com",confirmed:true as const,input:{type:"banner",name:"Banner",publicRead:false,fieldDefinitions:[{key:"title",name:"Title",type:"single_line_text_field",required:true}]}};
  const receipt=vi.fn(async(_write:import("./zoeShopifyApproval").ShopifyApprovalProposal)=>null as unknown);
  const propose=vi.fn(async(_query:string)=>write);
  const binding="a".repeat(64),port={binding,read:vi.fn(async()=>({})),approval:{propose,receipt}};
  let saved:ZoeAgentCheckpointState|undefined;
  const common={workspace,userRequest:"Create a banner definition in Shopify",conversation:[],system:"Implement",project:{title:"Shop",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},maxSteps:5,verifyCandidate:async()=>({state:"passed" as const}),checkpoint:async(state:ZoeAgentCheckpointState)=>{saved=structuredClone(state);}};
  const generate=vi.fn(async()=>call("content.propose",JSON.stringify({method:write.method,input:write.input})));
  await expect(runZoeProjectAgent({...common,shopifyDiscovery:port,generate})).rejects.toMatchObject({code:"AGENT_SHOPIFY_APPROVAL_REQUIRED"});
  expect(generate).toHaveBeenCalledTimes(1);expect(saved?.shopifyApproval).toBe(true);expect(saved?.nextStep).toBe(1);expect(saved?.observations.at(-1)?.response).toEqual(write);
  const pending=saved!;generate.mockClear();
  await expect(runZoeProjectAgent({...common,restoreCheckpoint:pending,shopifyDiscovery:port,generate})).rejects.toMatchObject({code:"AGENT_SHOPIFY_APPROVAL_REQUIRED"});expect(generate).not.toHaveBeenCalled();
  receipt.mockResolvedValue({state:"confirmed",operationId:"c".repeat(64),result:{id:"gid://shopify/MetaobjectDefinition/1",name:"Banner",type:"banner"}});
  const stop=Error("SYNTHETIC_STOP");
  await expect(runZoeProjectAgent({...common,restoreCheckpoint:pending,shopifyDiscovery:port,generate:async(request,step)=>{expect(step).toBe(1);expect(request.user).toContain("shopify_content_confirmed");expect(request.user).toContain("gid://shopify/MetaobjectDefinition/1");throw stop;}})).rejects.toBe(stop);
  expect(propose).toHaveBeenCalledTimes(1);
 });
});

it("preserves a media approval, refuses tool upgrades on old checkpoints, and resumes at the next paid step",async()=>{
 const {parseProposedShopifyMedia,bindShopifyApprovalAsset}=await import("./zoeShopifyApproval");
 const assetId="asset_0123456789abcdef",write=bindShopifyApprovalAsset(parseProposedShopifyMedia(JSON.stringify({method:"files.publish",input:{assetId}}),"example.myshopify.com")!,{id:assetId,sha256:"a".repeat(64),kind:"image",mimeType:"image/png",byteLength:10,altText:null,visibility:"private",state:"ready",origin:"generated"})!;
 const receipt=vi.fn(async(_write:import("./zoeShopifyApproval").ShopifyApprovalProposal)=>null as unknown);
 const binding="a".repeat(64),port={binding,read:vi.fn(async()=>({})),approval:{media:true as const,propose:vi.fn(async()=>write),receipt}};
 let saved:ZoeAgentCheckpointState|undefined;
 const common={workspace,userRequest:`Publish ${assetId} to Shopify`,conversation:[],system:"Implement",project:{title:"Shop",stackId:"tanstack-start-v1",sourceVersion:2,activePath:null},maxSteps:5,verifyCandidate:async()=>({state:"passed" as const}),checkpoint:async(state:ZoeAgentCheckpointState)=>{saved=structuredClone(state);}};
 const generate=vi.fn(async()=>call("content.propose",JSON.stringify({method:write.method,input:write.input})));
 await expect(runZoeProjectAgent({...common,shopifyDiscovery:port,generate})).rejects.toMatchObject({code:"AGENT_SHOPIFY_APPROVAL_REQUIRED"});
 expect(generate).toHaveBeenCalledTimes(1);expect(saved?.shopifyMediaApproval).toBe(true);expect(saved?.observations.at(-1)?.response).toEqual(write);
 const pending=saved!;generate.mockClear();
 await expect(runZoeProjectAgent({...common,restoreCheckpoint:pending,shopifyDiscovery:port,generate})).rejects.toMatchObject({code:"AGENT_SHOPIFY_APPROVAL_REQUIRED"});expect(generate).not.toHaveBeenCalled();
 await expect(runZoeProjectAgent({...common,restoreCheckpoint:pending,shopifyDiscovery:{...port,approval:{propose:port.approval.propose,receipt}},generate})).rejects.toMatchObject({code:"AGENT_INVALID_RESPONSE"});expect(generate).not.toHaveBeenCalled();
 receipt.mockResolvedValue({state:"confirmed",operationId:"c".repeat(64),result:{id:"gid://shopify/MediaImage/1",filename:write.asset.filename,status:"PROCESSING"}});
 const stop=Error("SYNTHETIC_STOP");
 await expect(runZoeProjectAgent({...common,restoreCheckpoint:pending,shopifyDiscovery:port,generate:async(request,step)=>{expect(step).toBe(1);expect(request.user).toContain("gid://shopify/MediaImage/1");expect(request.user).toContain("PROCESSING");throw stop;}})).rejects.toBe(stop);
 expect(port.approval.propose).toHaveBeenCalledOnce();
});
