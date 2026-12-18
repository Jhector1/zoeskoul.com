import {beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({binding:vi.fn(),find:vi.fn(),image:vi.fn(),video:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildMediaGenerationJob:{findUnique:f.find}}}));
vi.mock("./zoeDurableGenerationGrant",()=>({durableGenerationBinding:f.binding}));
vi.mock("./zoeProjectImageGeneration",()=>({generateZoeProjectImage:f.image}));
vi.mock("./zoeProjectVideoGeneration",()=>({generateZoeProjectVideo:f.video}));
vi.mock("./zoeOpenAiImageGeneration",()=>({ZOE_OPENAI_IMAGE_MODEL:"reviewed-image"}));
vi.mock("./zoeGeminiVideoGeneration",()=>({ZOE_GEMINI_VIDEO_MODEL:"reviewed-video"}));
import {dispatchDurableMediaIntent,recoverDurableMediaIntent} from "./zoeDurableMediaIntent";
import type {ZoeSemanticIntent} from "./zoeSemanticIntent";
const id="12345678-1234-4123-8123-123456789abc";
const projectId="project_123",userId="owner";
const scope={userId,projectId,operationId:`zb:edit:${projectId}:${id}`,sourceVersion:0};
const req=new Request("https://build.example/api/build/projects/project_123/assistant/intent",{method:"POST"});
const binding={scope,grant:{route:"intent",body:{baseVersion:0,initialGeneration:true,autoContinue:true}}};
const assetId="asset_"+id.replaceAll("-","");
const job={id,assetId,state:"completed"};
const imageIntent={action:"generate_image",pagePath:"none",provider:"",reply:"",image:{prompt:"A cat",aspectRatio:"1:1",background:"opaque"}} as ZoeSemanticIntent;
const videoIntent={action:"generate_video",pagePath:"none",provider:"",reply:"",video:{prompt:"A cat",aspectRatio:"16:9",durationSeconds:5,resolution:"360p"}} as ZoeSemanticIntent;
const check=vi.fn(async()=>{});
beforeEach(()=>{vi.resetAllMocks();check.mockResolvedValue(undefined);f.binding.mockReturnValue(binding);f.find.mockResolvedValue(null);f.image.mockResolvedValue(job);});
describe("durable standalone media at private source version zero",()=>{
  it("reuses the canonical image port with a stable logical job id and persists a chat receipt",async()=>{
    expect(await recoverDurableMediaIntent(req,scope,check)).toBeNull();
    expect(await dispatchDurableMediaIntent(req,scope,imageIntent,check)).toMatchObject({ok:true,text:expect.stringContaining(assetId)});
    const [request,project,readInput,agent]=f.image.mock.calls[0]!;
    expect(request).toBe(req);expect(project).toBe(projectId);
    expect(await readInput()).toMatchObject({requestId:id,kind:"image",quality:"low",prompt:"A cat"});
    expect(agent).toEqual({userId,checkExecution:check});
  });
  it("recovers a completed image without calling the provider again",async()=>{
    f.find.mockResolvedValue({...job,ownerId:userId,buildProjectId:projectId,kind:"image",funding:"credit-metered",providerId:"openai",modelId:"reviewed-image"});
    expect(await recoverDurableMediaIntent(req,scope,check)).toMatchObject({ok:true,text:expect.stringContaining(assetId)});
    expect(f.image).not.toHaveBeenCalled();expect(f.video).not.toHaveBeenCalled();
  });
  it("uses the canonical video job port and returns a durable polling receipt",async()=>{
    f.video.mockResolvedValue({...job,state:"completed"});
    expect(await dispatchDurableMediaIntent(req,scope,videoIntent,check)).toMatchObject({ok:true});
    expect(f.video).toHaveBeenCalledWith(req,projectId,expect.objectContaining({requestId:id,resolution:"360p"}),{userId,checkExecution:check});
  });
  it("refuses an unbound, non-initial, stale, cross-owner or cross-project grant before provider or job access",async()=>{
    for(const invalid of [undefined,{...binding,grant:{...binding.grant,body:{baseVersion:0,autoContinue:true}}},
      {...binding,scope:{...scope,sourceVersion:1}},{...binding,scope:{...scope,userId:"other"}},
      {...binding,scope:{...scope,projectId:"other"}},{...binding,grant:{...binding.grant,route:"edit"}}]){
      f.binding.mockReturnValue(invalid);
      await expect(dispatchDurableMediaIntent(req,scope,imageIntent,check)).rejects.toMatchObject({code:"BUILD_FORBIDDEN"});
      await expect(recoverDurableMediaIntent(req,scope,check)).rejects.toMatchObject({code:"BUILD_FORBIDDEN"});
    }
    expect(f.image).not.toHaveBeenCalled();expect(f.find).not.toHaveBeenCalled();
  });
  it("never starts a standalone job for an image placement request or a stopped execution",async()=>{
    await expect(dispatchDurableMediaIntent(req,scope,{...imageIntent,imagePlacement:"website"},check)).rejects.toMatchObject({code:"MEDIA_INPUT_INVALID"});
    check.mockRejectedValueOnce(new Error("STOP"));
    await expect(dispatchDurableMediaIntent(req,scope,imageIntent,check)).rejects.toThrow("STOP");
    expect(f.image).not.toHaveBeenCalled();
  });
});
