import {describe,it,expect,vi} from "vitest";
import {retainZoeComposerImages} from "./zoeComposerImageAttachments";
const projectId="project-1",id=`asset_${"a".repeat(32)}`;
const file=new File([new Uint8Array([1,2,3])],"image.jpg",{type:"image/jpeg"});
const signal=new AbortController().signal;
const receipt={ok:true,asset:{id,kind:"image",origin:"uploaded",mimeType:"image/jpeg",width:1,height:1,byteLength:3,altText:null,previewPath:`/api/build/projects/${projectId}/media/${id}`}};
describe("composer retains private attachment before text dispatch",()=>{
  it("retains actual attachment-only request with exact server handle",async()=>{
    const fetcher=vi.fn(async()=>Response.json(receipt,{status:201}));
    const text=await retainZoeComposerImages({projectId,prompt:"",files:[file],signal},fetcher);
    expect(text).toContain("I attached images");expect(text).toContain(id);
    expect(fetcher).toHaveBeenCalledWith(`/api/build/projects/${projectId}/media`,expect.objectContaining({body:file,method:"POST"}));
  });
  it("rejects unsupported media before sending any upload and never ignores a lost or foreign receipt",async()=>{
    const fetcher=vi.fn(async()=>Response.json(receipt));
    await expect(retainZoeComposerImages({projectId,prompt:"use files",files:[file,new File(["test"],"a.pdf",{type:"application/pdf"})],signal},fetcher)).rejects.toThrow("unsupported attachment");
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json({...receipt,asset:{...receipt.asset,previewPath:"/foreign"}}));
    await expect(retainZoeComposerImages({projectId,prompt:"use image",files:[file],signal},fetcher)).rejects.toThrow();
  });
});
