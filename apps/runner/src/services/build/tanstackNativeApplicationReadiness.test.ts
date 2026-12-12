import { describe, expect, it, vi } from "vitest";
import { probeNativeApplicationReadiness } from "./tanstackNativeApplicationReadiness.js";
import { isTanstackSsrReady } from "./tanstackPreviewRuntimePolicy.js";
const host="p-test.localhost";
const page={status:200,headers:{"content-type":"text/html"},bodyBase64:Buffer.from("<html><head></head><body>OK</body></html>").toString("base64"),setCookies:[]};
const redirect=(location:string)=>({status:302,headers:{location},bodyBase64:"",setCookies:["sid=x"]});
describe("canonical native application readiness",()=>{
  it("probes the native root with the exact host and no credentials",async()=>{
    const send=vi.fn(async()=>page);
    expect(isTanstackSsrReady(await probeNativeApplicationReadiness("container",host,1000,send))).toBe(true);
    expect(send).toHaveBeenCalledWith("container",{operation:"native-application-http",method:"GET",path:"/",host,origin:`https://${host}`,accept:"text/html",contentType:"",cookie:"",range:"",serverFn:false,bodyBase64:""},expect.objectContaining({purpose:"readiness"}));
  });
  it("follows a same-origin login redirect without carrying cookies",async()=>{
    const send=vi.fn().mockResolvedValueOnce(redirect("/login")).mockResolvedValueOnce(page);
    expect(isTanstackSsrReady(await probeNativeApplicationReadiness("container",host,1000,send))).toBe(true);
    expect(send.mock.calls[1]?.[1]).toMatchObject({path:"/login",cookie:""});
  });
  it.each(["https://outside.example/", "//outside.example/", "/.well-known/zoebuild/admit", "/_zoebuild/internal", "/"])("does not follow %s",async(location)=>{
    const send=vi.fn(async()=>redirect(location));
    expect(isTanstackSsrReady(await probeNativeApplicationReadiness("container",host,1000,send))).toBe(false);
    expect(send).toHaveBeenCalledOnce();
  });
  it("rejects a non-document response",async()=>{
    const send=vi.fn(async()=>({...page,bodyBase64:""}));
    expect(isTanstackSsrReady(await probeNativeApplicationReadiness("container",host,1000,send))).toBe(false);
  });
  it("bounds redirect chains",async()=>{
    let n=0;const send=vi.fn(async()=>redirect(`/step${++n}`));
    expect(isTanstackSsrReady(await probeNativeApplicationReadiness("container",host,1000,send))).toBe(false);
    expect(send).toHaveBeenCalledTimes(4);
  });
  it("fails before transport when the budget is exhausted",async()=>{
    const send=vi.fn(async()=>page);
    await expect(probeNativeApplicationReadiness("container",host,0,send)).rejects.toMatchObject({stage:"deadline"});
    expect(send).not.toHaveBeenCalled();
  });
});
