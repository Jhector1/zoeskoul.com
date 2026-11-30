import {describe,expect,it} from "vitest";
import {makeZoeReferencePlacementReferences,readZoeReferencePlacementReferences,readZoeVideoPlacementReferences} from "./zoeVideoReferencePlacement";
import {readZoeMediaPlacementReceipt,verifyZoeMediaPlacement} from "./zoeMediaPlacement";
import {parseZoeSemanticIntent,zoeSemanticIntentSchema} from "./zoeSemanticIntent";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
const id="asset_"+"a".repeat(32),other="asset_"+"b".repeat(32),hash="c".repeat(64);
const row={sourceAssetId:id,profileId:"image-card-v1",sha256:hash};
const ref=makeZoeReferencePlacementReferences(id,"image-card",[row])[0]!;
const receipt={assetId:id,path:ref.path,checksum:`sha256:${hash}`,usage:"image-card" as const,references:[ref.path]};
const workspace=(content:string)=>({nodes:[{kind:"file",content}]} as unknown as WorkspaceStateV2);
const intent={action:"place_image",pagePath:"none",provider:"",reply:"",conversationMode:"act",imagePlacement:"website",imageReferenceAssetId:id,imagePlacementUsage:"image-card"};
const parse=(value:unknown,enabled=true)=>parseZoeSemanticIntent(value,true,[id],true,true,[],enabled);
describe("MEDIA4E2D existing optimized image references",()=>{
  it("selects exactly the card or hero profile and correct extension",()=>{
    expect(ref.path).toBe(`__zoebuild_media/v1/${id}/image-card-v1/${hash}.webp`);
    expect(makeZoeReferencePlacementReferences(id,"image-hero",[{...row,profileId:"image-hero-v1"}])[0]?.path).toContain("/image-hero-v1/");
  });
  it("rejects wrong scope, profile, extension, extra refs and video-only parser input",()=>{
    expect(()=>makeZoeReferencePlacementReferences(id,"image-card",[{...row,sourceAssetId:other}])).toThrow();
    expect(()=>makeZoeReferencePlacementReferences(id,"image-hero",[row])).toThrow();
    expect(()=>makeZoeReferencePlacementReferences(id,"image-card",[row,row])).toThrow();
    expect(()=>readZoeReferencePlacementReferences(id,"image-card",[ref.path.replace(".webp",".mp4")])).toThrow();
    expect(()=>readZoeVideoPlacementReferences(id,"image-card",[ref.path])).toThrow();
  });
  it("verifies saved image receipt without staging binary content",async()=>{
    expect(readZoeMediaPlacementReceipt(receipt,id)).toEqual(receipt);
    expect(()=>readZoeMediaPlacementReceipt({...receipt,checksum:"sha256:"+"d".repeat(64)},id)).toThrow();
    await verifyZoeMediaPlacement(workspace(JSON.stringify(ref.path)),receipt);
    await expect(verifyZoeMediaPlacement(workspace(ref.path),receipt)).rejects.toThrow();
  });
  it("gates semantic usage while retaining legacy image placement when disabled",()=>{
    expect(zoeSemanticIntentSchema(true,true,true,true).required).toContain("imagePlacementUsage");
    expect(zoeSemanticIntentSchema(true,true,true).required).not.toContain("imagePlacementUsage");
    expect(parse(intent)).toMatchObject({action:"place_image",placementAssetId:id,placementUsage:"image-card"});
    expect(parse(intent,false)).not.toHaveProperty("placementUsage");
    expect(parse({...intent,imagePlacementUsage:"image-hero"})).toMatchObject({placementUsage:"image-hero"});
    expect(parse({...intent,imagePlacementUsage:"video-inline"}).action).toBe("clarify");
    expect(parse({...intent,imageReferenceAssetId:other}).action).toBe("clarify");
    expect(parse({...intent,conversationMode:"discuss"}).action).toBe("answer");
  });
});
