import {describe,expect,it} from "vitest";
import {readZoeChatGeneratedImage} from "./zoeChatGeneratedImage";

const id="asset_0f839edc08354245a39b11995df905e7";
const receipt=`Generated image saved to project assets.\n\nAsset: ${id}\n\nOpen Code → Assets to view it. Application source is unchanged; automatic placement is not connected yet.`;
const read=(role:string,message:string,projectId="project_123")=>readZoeChatGeneratedImage(role,message,projectId);

describe("MEDIA3B historical generated image receipt display",()=>{
  it("renders the persisted receipt without repeating the internal asset ID",()=>{
    expect(read("assistant",receipt)).toEqual({assetId:id,previewPath:`/api/build/projects/project_123/media/${id}`,displayText:"Generated image saved to project assets.\n\nApplication source is unchanged."});
  });
  it("never interprets user messages as generated image receipts",()=>{
    expect(read("user",receipt)).toBeNull();
  });
  it("does not interpret prose, markdown, extra receipts, or arbitrary URLs",()=>{
    for(const text of ["Here is an image",`Example:\n${receipt}`,`${receipt}\n`,`${receipt}\n${receipt}`,receipt.replace(id,"https://example.test/image.png"),receipt.replace(id,"../secret")])expect(read("assistant",text)).toBeNull();
  });
  it("uses only the currently scoped project's private route",()=>{
    expect(read("assistant",receipt,"other_project")?.previewPath).toBe(`/api/build/projects/other_project/media/${id}`);
    expect(read("assistant",receipt,"../other")).toBeNull();
  });
  it("rejects noncanonical generated asset IDs",()=>{
    for(const bad of ["asset_abc",id.toUpperCase(),id+"0",id.replace("0f83","zzzz")])expect(read("assistant",receipt.replace(id,bad))).toBeNull();
  });
});
