import { describe, expect, it } from "vitest";
import { createDevelopmentPreviewBrowserSession } from "./reactPreviewDevelopmentBrowserSession";

const previewId="preview_11111111-1111-4111-8111-111111111111";
const documentUrl=`/api/build/projects/project/preview/${previewId}/development/content/dpg1.${"A".repeat(43)}/`;
function setup(receipt:Record<string,unknown>) {
  let clock=1000;
  const headers: (string|null)[]=[];
  const controller=createDevelopmentPreviewBrowserSession({buildProjectId:"project",now:()=>clock,
    fetchClient:async (url,init)=>{
      const {sourceVersion}=JSON.parse(String(init.body));
      let body:Record<string,unknown>={ok:true,sourceVersion};
      if(url.endsWith("/start"))body={...body,previewId};
      else if(url.endsWith("/read-access"))body={...body,documentUrl,basePath:documentUrl};
      else if(url.endsWith("/update")) {
        headers.push(new Headers(init.headers).get("X-Zoe-Grant-Reuse"));
        body={...body,action:"updated",...receipt};
      }
      return new Response(JSON.stringify(body),{headers:{"Content-Type":"application/json"}});
    }});
  return {controller,headers,advance:(ms:number)=>{clock+=ms;}};
}
describe("durable preview grant reuse",()=>{
  it("keeps the same URL and original renewal clock across multiple acknowledged updates",async()=>{
    const {controller,headers,advance}=setup({grantReused:true,grantRenewed:false});
    const initial=await controller.start(1);
    advance(20_000);
    expect(await controller.update(2)).toEqual({...initial,sourceVersion:2});
    advance(30_000);
    expect(await controller.update(3)).toEqual({...initial,sourceVersion:3});
    expect(headers).toEqual(["1","1"]);
    advance(10_000);
    expect(controller.renewalDue()).toBe(true);
  });
  it("does not request reuse after the ordinary renewal deadline",async()=>{
    const {controller,headers,advance}=setup({grantRenewed:true});
    await controller.start(1);advance(60_000);
    expect((await controller.update(2)).grantIssuedAt).toBe(61_000);
    expect(headers).toEqual([null]);
    expect(controller.renewalDue()).toBe(false);
  });
  it("rejects unexpected reuse even if the server claims success",async()=>{
    const {controller,advance}=setup({grantReused:true,grantRenewed:false});
    await controller.start(1);advance(60_000);
    await expect(controller.update(2)).rejects.toMatchObject({code:"UNAVAILABLE"});
  });
  it("rejects contradictory grant receipts",async()=>{
    const {controller}=setup({grantReused:true,grantRenewed:true});
    await controller.start(1);
    await expect(controller.update(2)).rejects.toMatchObject({code:"UNAVAILABLE"});
  });
  it("retains the normal renewal path when the grant was not reused",async()=>{
    const {controller,advance}=setup({grantRenewed:true});
    await controller.start(1);advance(5000);
    expect((await controller.update(2)).grantIssuedAt).toBe(6000);
  });
});
