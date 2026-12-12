import {describe,expect,it} from "vitest";
import {normalizeNativeApplicationPath,parseNativeApplicationHttpReply,parseNativeApplicationHttpRequest} from "./tanstackNativeApplicationHttp";
const request={operation:"native-application-http",path:"/inventory?low=true",method:"GET",accept:"text/html",contentType:"",cookie:"session=x",range:"",host:"p-one.preview.test",origin:"https://p-one.preview.test",serverFn:false,bodyBase64:""};
describe("native application HTTP boundary",()=>{
  it("preserves normal root paths and methods",()=>{
    expect(parseNativeApplicationHttpRequest(request).path).toBe("/inventory?low=true");
    expect(parseNativeApplicationHttpRequest({...request,method:"POST",contentType:"application/x-www-form-urlencoded",bodyBase64:Buffer.from("a=1").toString("base64")}).method).toBe("POST");
  });
  it("preserves only actual, bounded browser Fetch Metadata",()=>{
    expect(parseNativeApplicationHttpRequest(request).fetchSite).toBeUndefined();
    for(const fetchSite of ["same-origin","same-site","cross-site","none"]){
      expect(parseNativeApplicationHttpRequest({...request,fetchSite}).fetchSite).toBe(fetchSite);
    }
    expect(()=>parseNativeApplicationHttpRequest({...request,fetchSite:"same-origin, cross-site"})).toThrow();
    expect(()=>parseNativeApplicationHttpRequest({...request,headers:{"Sec-Fetch-Site":"same-origin"}})).toThrow();
  });
  it("rejects traversal, reserved platform endpoints and arbitrary destinations",()=>{
    for(const path of ["//evil","/../secret","/%2e%2e/secret","/.well-known/zoebuild/admit","/%2ewell-known/zoebuild/admit","/_zoebuild_internal/health","/ok%2fno"])
      expect(()=>normalizeNativeApplicationPath(path)).toThrow();
    expect(()=>parseNativeApplicationHttpRequest({...request,origin:"https://other.test"})).toThrow();
  });
  it("retains multiple cookies and bounded redirects",()=>{
    const reply={id:1,status:303,headers:{location:"/dashboard","x-tss-serialized":"true"},bodyBase64:"",setCookies:["a=1; Path=/","b=2; Path=/"]};
    expect(parseNativeApplicationHttpReply(reply).setCookies).toHaveLength(2);
    expect(parseNativeApplicationHttpReply(reply).headers["x-tss-serialized"]).toBe("true");
    expect(parseNativeApplicationHttpRequest({...request,serverFn:true}).serverFn).toBe(true);
    expect(()=>parseNativeApplicationHttpRequest({...request,serverFn:"true"})).toThrow();
    expect(()=>parseNativeApplicationHttpReply({...reply,headers:{location:"x\r\ny"}})).toThrow();
  });
});
