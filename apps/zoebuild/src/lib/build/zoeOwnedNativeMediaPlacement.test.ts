import {afterEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
const mocks=vi.hoisted(()=>{const list=vi.fn();return {read:vi.fn(),placement:vi.fn(),list,budget:vi.fn(),catalog:vi.fn(()=>({ownership:{},catalog:{},list})),store:vi.fn(()=>({})),variants:vi.fn(()=>({})),variantStore:vi.fn(()=>({}))};});
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/build-application",()=>({readPrivateBuildMediaImage:vi.fn(),readPrivateBuildMediaPlacementVariants:mocks.placement,readPrivateBuildMediaVariant:mocks.read}));
vi.mock("./privateBuildMediaHttp",()=>({requirePrivateMediaReadBudget:mocks.budget}));
vi.mock("./prismaBuildMediaCatalog",()=>({createPrismaBuildMediaCatalog:mocks.catalog}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:mocks.store,createZoeBuildPrivateR2VariantStore:mocks.variantStore}));
vi.mock("./prismaBuildMediaVariantCatalog",()=>({createPrismaBuildMediaVariantCatalog:mocks.variants}));
vi.mock("./zoeMediaImagePilot",()=>({mediaPilotEnabled:vi.fn()}));
vi.mock("./zoeMediaVideoPilot",()=>({videoPilotEnabled:vi.fn()}));
import {prepareOwnedNativeMediaPlacement,createZoeAgentMediaTool} from "./zoeMediaPlacementServer";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const assetId=`asset_${"a".repeat(32)}`,sourceSha256="b".repeat(64),profileId="image-card-v1";
const bytes=Buffer.alloc(32);bytes.set([82,73,70,70,0,0,0,0,87,69,66,80]);
const sha256=createHash("sha256").update(bytes).digest("hex"),identity=`project-media-variants/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sourceSha256}/${profileId}`;
const ref=`__zoebuild_media/v1/${assetId}/${profileId}/${sha256}.webp`;
const row={...scope,sourceAssetId:assetId,sourceSha256,profileId,sha256,identity,objectKey:`${identity}/${sha256}`,mimeType:"image/webp",byteLength:bytes.length};
const workspace=(content:string):WorkspaceStateV2=>({version:2,language:"web",stdin:"",leftPct:30,expanded:[],openTabs:["node_entry"],entryFileId:"node_entry",activeFileId:"node_entry",nodes:[{id:"node_entry",kind:"file",name:"index.tsx",parentId:null,createdAt:1,updatedAt:1,content}]});
function enable(){
  vi.stubEnv("NODE_ENV","test");vi.stubEnv("ZOEBUILD_MANAGED_R2_READS","1");vi.stubEnv("ZOEBUILD_MANAGED_R2_WRITES","1");
  vi.stubEnv("ZOEBUILD_MANAGED_R2_CATALOG_PROJECT_ID",scope.buildProjectId);vi.stubEnv("ZOEBUILD_MANAGED_R2_CATALOG_OWNER_ID",scope.ownerId);vi.stubEnv("ZOEBUILD_MANAGED_R2_PILOT_PROJECT_ID","");
}
const input=()=>({userId:scope.ownerId,buildProjectId:scope.buildProjectId,workspace:workspace(`const src=import.meta.env.BASE_URL+'${ref}';`)});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();mocks.read.mockReset();mocks.budget.mockReset();mocks.list.mockReset();mocks.placement.mockReset();});
describe("owner-scoped existing media resolution",()=>{
  it("uses the authorized catalog once for duplicate exact references",async()=>{
    enable();mocks.read.mockResolvedValue({variant:row,bytes});
    const i=input();i.workspace=workspace(`const a='${ref}', b='${ref}';`);
    const r=await prepareOwnedNativeMediaPlacement(i);
    expect(r?.verifiedVariants).toHaveLength(1);expect(mocks.read).toHaveBeenCalledOnce();expect(mocks.budget).toHaveBeenCalledOnce();
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId,profileId}));
    expect(r?.workspace.nodes.some(n=>n.kind==="file"&&n.content.includes("__zoebuild_media"))).toBe(false);
  });
  it("ignores retired selectors, preserves owner-scoped reads, and skips source without a reserved literal",async()=>{
    enable();vi.stubEnv("ZOEBUILD_MANAGED_R2_CATALOG_PROJECT_ID","other_project");mocks.read.mockResolvedValue({variant:row,bytes});
    expect(await prepareOwnedNativeMediaPlacement(input())).not.toBeNull();
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId}));
    mocks.read.mockClear();mocks.store.mockClear();
    expect(await prepareOwnedNativeMediaPlacement({...input(),workspace:workspace("const x=1;")})).toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();expect(mocks.store).not.toHaveBeenCalled();
  });
  it("refuses missing, wrong-digest and tampered catalog bytes",async()=>{
    enable();for(const result of [null,{variant:{...row,sha256:"c".repeat(64)},bytes},{variant:row,bytes:Buffer.alloc(32)}]){
      mocks.read.mockResolvedValue(result);await expect(prepareOwnedNativeMediaPlacement(input())).rejects.toThrow();
    }
  });
});

it("reuses only owner-scoped existing variants, without exposing storage keys",async()=>{
  const descriptor=Object.getOwnPropertyDescriptor(process,"platform")!;
  Object.defineProperty(process,"platform",{...descriptor,value:"darwin"});
  try{
    enable();vi.stubEnv("ZOEBUILD_AGENT_MEDIA_REUSE_ENABLED","1");
    const checkExecution=vi.fn(async()=>{});
    const tool=createZoeAgentMediaTool({userId:scope.ownerId,buildProjectId:scope.buildProjectId,checkExecution});
    expect(tool).toBeDefined();
    expect(createZoeAgentMediaTool({userId:"foreign",buildProjectId:scope.buildProjectId,checkExecution})).toBeDefined();
    mocks.list.mockResolvedValue({items:[{id:assetId,width:600,height:400,altText:"Product",objectKey:"private-key",ownerId:scope.ownerId}],nextCursor:null});
    expect(await tool!({kind:"media_list",path:"",query:""})).toEqual({items:[{assetId,width:600,height:400,altText:"Product"}],nextCursor:null,instruction:expect.any(String)});
    expect(mocks.list).toHaveBeenCalledWith(scope,null);
    mocks.placement.mockResolvedValue([{variant:row,bytes}]);
    expect(await tool!({kind:"media_select",path:assetId,query:"image-card"})).toEqual({assetId,usage:"image-card",reference:ref});
    expect(mocks.placement).toHaveBeenCalledWith(expect.objectContaining({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId,usage:"image-card"}));
    expect(checkExecution).toHaveBeenCalledTimes(4);
    expect(await tool!({kind:"media_select",path:"https://external.example/image",query:"image-card"})).toEqual({error:"MEDIA_TOOL_INPUT_INVALID"});
    mocks.placement.mockResolvedValue(null);
    expect(await tool!({kind:"media_select",path:assetId,query:"image-card"})).toEqual({error:"MEDIA_VARIANT_UNAVAILABLE"});
    checkExecution.mockRejectedValueOnce(Error("STOP_REQUESTED"));
    await expect(tool!({kind:"media_list",path:"",query:""})).rejects.toThrow("STOP_REQUESTED");
    expect(mocks.list).toHaveBeenCalledTimes(1);
  }finally{Object.defineProperty(process,"platform",descriptor);}
});

it("optimizes a missing existing variant only when explicitly admitted and returns verified readback",async()=>{
  const descriptor=Object.getOwnPropertyDescriptor(process,"platform")!;Object.defineProperty(process,"platform",{...descriptor,value:"darwin"});
  try{
    enable();vi.stubEnv("ZOEBUILD_AGENT_MEDIA_REUSE_ENABLED","1");
    const checkExecution=vi.fn(async()=>{}),optimizeExisting=vi.fn(async()=>true);
    const tool=createZoeAgentMediaTool({userId:scope.ownerId,buildProjectId:scope.buildProjectId,checkExecution,optimizeExisting})!;
    mocks.placement.mockResolvedValueOnce(null).mockResolvedValueOnce([{variant:row,bytes}]);
    expect(await tool({kind:"media_select",path:assetId,query:"image-card"})).toEqual({assetId,usage:"image-card",reference:ref});
    expect(optimizeExisting).toHaveBeenCalledOnce();expect(optimizeExisting).toHaveBeenCalledWith(assetId,"image-card");
    expect(mocks.placement).toHaveBeenCalledTimes(2);
    mocks.placement.mockResolvedValue([{variant:row,bytes}]);await tool({kind:"media_select",path:assetId,query:"image-card"});expect(optimizeExisting).toHaveBeenCalledOnce();
    mocks.placement.mockResolvedValue(null);expect(await tool({kind:"media_select",path:assetId,query:"image-card"})).toEqual({error:"MEDIA_VARIANT_UNAVAILABLE"});
    expect(optimizeExisting).toHaveBeenCalledTimes(2);
  }finally{Object.defineProperty(process,"platform",descriptor);}
});

it("classifies a transient media read independently of invalid immutable media",async()=>{
 enable();mocks.read.mockRejectedValueOnce({code:"BUILD_MEDIA_R2_NETWORK_UNAVAILABLE"});
 await expect(prepareOwnedNativeMediaPlacement(input())).rejects.toMatchObject({code:"MANAGED_NATIVE_READ_TEMPORARY"});
 mocks.read.mockResolvedValueOnce({variant:{...row,sha256:"c".repeat(64)},bytes});
 await expect(prepareOwnedNativeMediaPlacement(input())).rejects.toMatchObject({code:"MANAGED_NATIVE_REFERENCE_INTEGRITY"});
});

it("selects existing verified video and poster references through the same agent media tool without invoking the image optimizer",async()=>{
 enable();const optimizeExisting=vi.fn(async()=>true),tool=createZoeAgentMediaTool({userId:scope.ownerId,buildProjectId:scope.buildProjectId,checkExecution:async()=>{},optimizeExisting})!;
 mocks.list.mockResolvedValueOnce({items:[{id:assetId,width:640,height:360,durationMs:5000,objectKey:"private-key"}],nextCursor:null});
 expect(await tool({kind:"media_list",path:"",query:"video"})).toMatchObject({items:[{assetId,durationMs:5000}]});expect(mocks.catalog).toHaveBeenCalledWith("video");
 const profiles=["video-desktop-v1","video-mobile-v1","video-poster-v1"];
 mocks.placement.mockResolvedValueOnce(profiles.map(profileId=>({variant:{...row,profileId},bytes})));
 const result=await tool({kind:"media_select",path:assetId,query:"video-inline"});
 expect(result).toMatchObject({assetId,usage:"video-inline",references:profiles.map(p=>`__zoebuild_media/v1/${assetId}/${p}/${sha256}.${p.endsWith("poster-v1")?"jpg":"mp4"}`)});
 expect(optimizeExisting).not.toHaveBeenCalled();
});
