import {describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {PrivateProjectImage} from "../../components/builder/projectMediaClient";
import {parseZoeSemanticIntent,recentZoeImageReferences,zoeSemanticIntentSchema} from "./zoeSemanticIntent";
import {readZoeChatGeneratedImage} from "./zoeChatGeneratedImage";
import {requestZoeChatImage} from "./zoeChatImageGeneration";
import {zoeMediaPlacementPath,stageVerifiedZoeMediaPlacement,assertZoeMediaPlacementReference,readZoeMediaPlacementReceipt,verifyZoeMediaPlacement} from "./zoeMediaPlacement";
const assetId="asset_0f839edc08354245a39b11995df905e7";
const requestId="12345678-1234-4123-8123-123456789abc";
const generatedId=`asset_${requestId.replaceAll("-","")}`;
const legacy=`Generated image saved to project assets.\n\nAsset: ${assetId}\n\nOpen Code → Assets to view it. Application source is unchanged; automatic placement is not connected yet.`;
const receipt=`Generated image saved to project assets.\n\nAsset: ${assetId}\n\nApplication source is unchanged.`;
const context={action:"generate_image",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"not-applicable",imagePrompt:"A house",imageAspectRatio:"3:2",imageBackground:"opaque",imageReferenceAssetId:"",imagePlacement:"none"};
const parse=(input:Record<string,unknown>)=>parseZoeSemanticIntent({...context,...input},true,[assetId]);
const png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
const checksum=`sha256:${createHash("sha256").update(Buffer.from(png,"base64")).digest("hex")}`;
const placement={assetId,path:zoeMediaPlacementPath(assetId),checksum};
const asset:PrivateProjectImage={id:assetId,kind:"image",origin:"generated",mimeType:"image/png",width:1,height:1,byteLength:Buffer.from(png,"base64").length,altText:null,previewPath:`/api/build/projects/project-1/media/${assetId}`};
const source:WorkspaceStateV2={version:2,language:"web",nodes:[{id:"page",kind:"file",name:"index.tsx",parentId:null,content:"export default 1",createdAt:1,updatedAt:1}],activeFileId:"page",entryFileId:"page",openTabs:["page"],expanded:[],leftPct:30,stdin:""};
const stage=(workspace=source)=>{let n=0;return stageVerifiedZoeMediaPlacement({source:workspace,asset,base64:png,checksum,timestamp:10,newFolderId:()=>`folder_${++n}`});};
describe("unified image editing and placement",()=>{
  it("does not authorize source changes for standalone generation",()=>{
    expect(parse({}).imagePlacement).toBeUndefined();
    expect(parse({imagePlacement:"website"}).imagePlacement).toBe("website");
    expect(()=>parse({imagePlacement:"maybe"})).toThrow();
    expect(zoeSemanticIntentSchema().properties.action.enum).not.toContain("place_image");
  });
  it("interprets new and legacy receipts only from assistant context",()=>{
    expect(recentZoeImageReferences([{role:"assistant",text:legacy},{role:"assistant",text:receipt},{role:"user",text:receipt.replace(assetId,generatedId)}],"project-1")).toEqual([assetId]);
    expect(readZoeChatGeneratedImage("assistant",receipt,"project-1")?.assetId).toBe(assetId);
  });
  it("requires an exact previous reference for editing or placement",()=>{
    expect(parse({action:"edit_image",imageReferenceAssetId:assetId}).image).toMatchObject({referenceAssetId:assetId});
    expect(parse({action:"place_image",imageReferenceAssetId:assetId,imagePlacement:"website"})).toMatchObject({action:"place_image",placementAssetId:assetId});
    expect(parse({action:"edit_image",imageReferenceAssetId:generatedId}).action).toBe("clarify");
    expect(()=>parse({action:"place_image",imageReferenceAssetId:assetId})).toThrow();
    expect(()=>parse({imageReferenceAssetId:assetId})).toThrow();
  });
  it("discussion never dispatches or places media",()=>{
    for(const action of ["generate_image","edit_image","place_image"])
      expect(parse({action,conversationMode:"discuss",imagePlacement:"website"}).action).toBe("answer");

    const video = {
      ...context,
      action:"generate_video",
      conversationMode:"discuss",
      videoPrompt:"A house",
      videoAspectRatio:"16:9",
      videoDurationSeconds:5,
      videoReferenceAssetId:"",
      videoPlacement:"none"
    };

    expect(parseZoeSemanticIntent(
      video,true,[assetId],true
    )).toEqual({
      action:"answer",pagePath:"none",provider:"",reply:""
    });

    expect(parseZoeSemanticIntent(
      {...video,conversationMode:"act"},true,[assetId],true
    ).action).toBe("generate_video");

    expect(()=>parseZoeSemanticIntent(
      video,true,[assetId],false
    )).toThrow("BUILD_INTENT_INVALID");

    expect(()=>parseZoeSemanticIntent(
      {...video,conversationMode:"act"},true,[assetId],false
    )).toThrow("BUILD_INTENT_INVALID");
  });
  it("sends one scoped edit dispatch using the original receipt and a new operation ID",async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:true,job:{id:requestId,state:"completed",assetId:generatedId}}));
    expect(await requestZoeChatImage({projectId:"project-1",requestId,image:parse({action:"edit_image",imageReferenceAssetId:assetId}).image!,signal:new AbortController().signal},fetcher)).toBe(generatedId);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({referenceAssetId:assetId,requestId});
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("stages a real PNG without changing the original or editor selection",async()=>{
    const candidate=stage();
    expect(source.nodes).toHaveLength(1);
    expect(candidate.nodes).toHaveLength(4);
    expect(candidate.activeFileId).toBe(source.activeFileId);
    expect(candidate.openTabs).toEqual(source.openTabs);
    expect(stage(candidate)).toBe(candidate);
    await verifyZoeMediaPlacement(candidate,placement);
  });
  it("rejects renamed or conflicting source nodes rather than overwriting them",()=>{
    const candidate=stage();
    const renamed={...candidate,nodes:candidate.nodes.map(n=>n.id===`zoebuild_app_media_${assetId}`?{...n,name:"renamed.png"}:n)};
    expect(()=>stage(renamed)).toThrow("MEDIA_PLACEMENT_PATH_CONFLICT");
    expect(()=>zoeMediaPlacementPath("../private")).toThrow();
  });
  it("requires the candidate source to reference the selected asset",()=>{
    expect(()=>assertZoeMediaPlacementReference([{content:"<img src='other.png'/>"}],assetId)).toThrow();
    expect(()=>assertZoeMediaPlacementReference([{content:`<img src={import.meta.env.BASE_URL + 'images/${assetId}.png'}/>`}],assetId)).not.toThrow();
  });
  it("verifies saved bytes, not just the claimed checksum or asset ID",async()=>{
    const candidate=stage();
    expect(()=>readZoeMediaPlacementReceipt(placement,generatedId)).toThrow();
    await expect(verifyZoeMediaPlacement(source,placement)).rejects.toThrow();
    const changed={...candidate,nodes:candidate.nodes.map(n=>n.kind==="file"&&n.binary?{...n,binary:{...n.binary,data:"A"+n.binary.data.slice(1)}}:n)};
    await expect(verifyZoeMediaPlacement(changed,placement)).rejects.toThrow();
  });
});
