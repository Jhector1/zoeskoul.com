import {describe,expect,it} from "vitest";
import {makeZoeVideoPlacementReferences,readZoeVideoPlacementReferences,assertZoeVideoPlacementReferences} from "./zoeVideoReferencePlacement";
import {parseZoeSemanticIntent,zoeSemanticIntentSchema} from "./zoeSemanticIntent";
import {readZoeMediaPlacementReceipt,verifyZoeMediaPlacement} from "./zoeMediaPlacement";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
const id="asset_"+"a".repeat(32),other="asset_"+"b".repeat(32),hash="c".repeat(64);
const rows=["video-background-mobile-v1","video-poster-v1"].map(profileId=>({sourceAssetId:id,profileId,sha256:hash}));
const refs=makeZoeVideoPlacementReferences(id,"video-background",rows);
const paths=refs.map(r=>r.path);
const workspace=(content:string)=>({nodes:[{kind:"file",content}]} as unknown as WorkspaceStateV2);
const intent={action:"place_video",pagePath:"none",provider:"",reply:"",conversationMode:"act",videoPlacement:"website",videoPlacementAssetId:id,videoPlacementUsage:"video-background"};
const parse=(value:unknown)=>parseZoeSemanticIntent(value,true,[],true,true,[id]);
describe("existing video placement references",()=>{
  it("selects exact immutable profile paths",()=>{
    expect(paths).toEqual([`__zoebuild_media/v1/${id}/video-background-mobile-v1/${hash}.mp4`,`__zoebuild_media/v1/${id}/video-poster-v1/${hash}.jpg`]);
    expect(makeZoeVideoPlacementReferences(id,"video-inline",["video-desktop-v1","video-mobile-v1","video-poster-v1"].map(profileId=>({sourceAssetId:id,profileId,sha256:hash})))).toHaveLength(3);
  });
  it("rejects missing, foreign, wrong profile and reordered variants",()=>{
    expect(()=>makeZoeVideoPlacementReferences(id,"video-background",rows.slice(0,1))).toThrow();
    expect(()=>makeZoeVideoPlacementReferences(id,"video-background",rows.map(r=>({...r,sourceAssetId:other})))).toThrow();
    expect(()=>readZoeVideoPlacementReferences(id,"video-inline",paths)).toThrow();
    expect(()=>readZoeVideoPlacementReferences(id,"video-background",[...paths].reverse())).toThrow();
  });
  it("requires all quoted references in the saved text",()=>{
    expect(()=>assertZoeVideoPlacementReferences(workspace(paths.map(p=>JSON.stringify(p)).join("\n")),refs)).not.toThrow();
    expect(()=>assertZoeVideoPlacementReferences(workspace(JSON.stringify(paths[0])),refs)).toThrow();
    expect(()=>assertZoeVideoPlacementReferences(workspace(paths.join("\n")),refs)).toThrow();
  });
  it("validates the receipt and rechecks saved references without importing binary files",async()=>{
    const receipt={assetId:id,path:paths[0]!,checksum:`sha256:${hash}`,usage:"video-background" as const,references:paths};
    expect(readZoeMediaPlacementReceipt(receipt,id)).toEqual(receipt);
    expect(()=>readZoeMediaPlacementReceipt({...receipt,checksum:"sha256:"+"d".repeat(64)},id)).toThrow();
    expect(()=>readZoeMediaPlacementReceipt(receipt,other)).toThrow();
    await verifyZoeMediaPlacement(workspace(paths.map(p=>JSON.stringify(p)).join("\n")),receipt);
    await expect(verifyZoeMediaPlacement(workspace("none"),receipt)).rejects.toThrow();
  });
  it("keeps existing video selection available without provider generation",()=>{
    const schema=zoeSemanticIntentSchema(false,false,true);
    expect(schema.properties.action.enum).toContain("place_video");
    expect(schema.properties.action.enum).not.toContain("generate_video");
    expect(schema.required).toEqual(expect.arrayContaining(["videoPlacement","videoPlacementAssetId","videoPlacementUsage"]));
    expect(schema.required).not.toContain("videoPrompt");
    expect(parseZoeSemanticIntent(intent,false,[],false,true,[id])).toMatchObject({action:"place_video",placementAssetId:id,placementUsage:"video-background"});
    expect(parseZoeSemanticIntent({...intent,videoPlacementAssetId:other},false,[],false,true,[id]).action).toBe("clarify");
    expect(()=>parseZoeSemanticIntent({...intent,action:"generate_video"},false,[],false,true,[id])).toThrow();
  });
  it("gates the action and schema, distinguishes discussion and rejects unknown selections",()=>{
    expect(zoeSemanticIntentSchema(true,true).properties.action.enum).not.toContain("place_video");
    expect(zoeSemanticIntentSchema(true,true,true).properties.action.enum).toContain("place_video");
    expect(()=>parseZoeSemanticIntent(intent,true,[],true)).toThrow();
    expect(parse(intent)).toMatchObject({action:"place_video",placementAssetId:id,placementUsage:"video-background"});
    expect(parse({...intent,videoPlacementAssetId:other}).action).toBe("clarify");
    expect(parse({...intent,videoPlacementUsage:"none"}).action).toBe("clarify");
    expect(parse({...intent,conversationMode:"discuss"}).action).toBe("answer");
    expect(parse({...intent,runtimeSupport:"unsupported"}).action).toBe("answer");
  });
});
