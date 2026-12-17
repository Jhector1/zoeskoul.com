import {describe,it,expect} from "vitest";
import {buildZoeImageReferenceEvidence} from "./zoeImageReferenceEvidence";
import {parseZoeSemanticIntent} from "./zoeSemanticIntent";
const id=(n:number)=>`asset_${n.toString(16).padStart(32,"0")}`;
const asset=(n:number)=>({id:id(n),kind:"image",origin:"generated",mimeType:"image/png",width:1536,height:1024,altText:null});
const receipt=(n:number)=>`Generated image saved to project assets.\n\nAsset: ${id(n)}\n\nApplication source is unchanged.`;
const base={projectId:"project-1",conversation:[],sourcePaths:[],catalog:[asset(2),asset(1)]};
describe("persistent image reference evidence",()=>{
  it("recovers a placed image after its chat receipt falls outside the conversation window",()=>{
    const evidence=buildZoeImageReferenceEvidence({...base,sourcePaths:[`public/images/${id(1)}.png`]});
    expect(evidence.map(x=>x.assetId)).toEqual([id(1),id(2)]);
    expect(evidence[0]?.applicationPath).toBe(`public/images/${id(1)}.png`);
    const intent=parseZoeSemanticIntent({action:"edit_image",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"not-applicable",imagePrompt:"Brighten the house",imageAspectRatio:"3:2",imageBackground:"opaque",imagePlacement:"none",imageReferenceAssetId:id(1)},true,evidence.map(x=>x.assetId));
    expect(intent.image?.referenceAssetId).toBe(id(1));
    expect(intent.imagePlacement).toBeUndefined();
  });
  it("recovers a standalone image with no saved application path",()=>{
    expect(buildZoeImageReferenceEvidence({...base,catalog:[asset(1)]}).map(x=>x.assetId)).toEqual([id(1)]);
  });
  it("never lets a user or assistant receipt or source path authorize absent catalog assets",()=>{
    const evidence=buildZoeImageReferenceEvidence({...base,conversation:[{role:"assistant",text:receipt(3)},{role:"user",text:receipt(4)}],sourcePaths:[`public/images/${id(5)}.png`]});
    expect(evidence.map(x=>x.assetId)).toEqual([id(2),id(1)]);
  });
  it("prefers a verified recent receipt over a placed image",()=>{
    expect(buildZoeImageReferenceEvidence({...base,conversation:[{role:"assistant",text:receipt(1)}],sourcePaths:[`public/images/${id(2)}.png`]}).map(x=>x.assetId)).toEqual([id(1),id(2)]);
  });
  it("filters unsupported media and bounds context",()=>{
    const evidence=buildZoeImageReferenceEvidence({...base,catalog:[{...asset(90),origin:"uploaded"},{...asset(91),mimeType:"image/jpeg"},{...asset(92),id:"bad"},...Array.from({length:30},(_,i)=>asset(i+1)),asset(1)]});
    expect(evidence.length).toBe(24);
    expect(evidence[0]?.assetId).toBe(id(90));
    expect(evidence[1]?.assetId).toBe(id(91));
    expect(evidence[23]?.assetId).toBe(id(22));
    expect(evidence[0]?.origin).toBe("uploaded");
  });
});

it("prioritizes the exact current owner catalog attachment over catalog recency and ignores foreign handles",()=>{
 const attachment=(n:number)=>`Place this image.\n\nAttached project images (owner-verified asset references; use the existing media catalog): ${id(n)}. The text model has metadata, not image pixels. Do not invent visual observations.`;
 const evidence=buildZoeImageReferenceEvidence({...base,conversation:[{role:"user",text:attachment(1)},{role:"user",text:attachment(9)}],catalog:[asset(2),{...asset(1),origin:"uploaded"}]});
 expect(evidence.map(x=>x.assetId)).toEqual([id(1),id(2)]);
 expect(evidence[0]?.recentConversation).toBe(true);
});
