import {ZOEBUILD_PREVIEW_TRANSPORT_LIMITS as limits} from "@zoeskoul/build-executor-contracts";
import {describe,expect,it} from "vitest";
import {normalizeNativeApplicationPath,parseNativeApplicationHttpReply,parseNativeApplicationHttpRequest} from "./tanstackNativeApplicationHttp";
const request={operation:"native-application-http",path:"/inventory?low=true",method:"GET",accept:"text/html",contentType:"",cookie:"session=x",range:"",host:"p-one.preview.test",origin:"https://p-one.preview.test",serverFn:false,bodyBase64:""};
describe("native application HTTP boundary",()=>{
  it("bounds large forward AV ranges without changing ordinary HTTP requests",()=>{
    const media={...request,path:"/media/clip.mp4",range:"bytes=0-"};
    expect(parseNativeApplicationHttpRequest(media).range).toBe(`bytes=0-${limits.responseBytes-1}`);
    expect(parseNativeApplicationHttpRequest({...media,range:"bytes=900-99999999"}).range).toBe(`bytes=900-${900+limits.responseBytes-1}`);
    for(const range of ["bytes=0-1","bytes=-1024","bytes=0-1,5-6",""])
      expect(parseNativeApplicationHttpRequest({...media,range}).range).toBe(range);
    expect(parseNativeApplicationHttpRequest({...media,path:"/download"}).range).toBe("bytes=0-");
    expect(parseNativeApplicationHttpRequest({...media,method:"HEAD"}).range).toBe("bytes=0-");
    expect(()=>parseNativeApplicationHttpRequest({...media,range:"bytes=10-1"})).toThrow();
    expect(()=>parseNativeApplicationHttpRequest({...media,range:"bytes=9007199254740991-"})).toThrow();
    expect(parseNativeApplicationHttpRequest(parseNativeApplicationHttpRequest(media)).range).toBe(`bytes=0-${limits.responseBytes-1}`);
  });
  it("validates full-budget binary responses without recursive regex overflow",()=>{
    const reply={id:1,status:206,headers:{"content-type":"video/mp4","content-range":`bytes 0-${limits.responseBytes-1}/${limits.responseBytes+1}`},bodyBase64:Buffer.alloc(limits.responseBytes,0xab).toString("base64"),setCookies:[]};
    expect(parseNativeApplicationHttpReply(reply).bodyBase64).toBe(reply.bodyBase64);
    for(const bodyBase64 of ["AB==","A A=","AAAA\n","AAAA=","A-_A",Buffer.alloc(limits.responseBytes+1).toString("base64")])
      expect(()=>parseNativeApplicationHttpReply({...reply,bodyBase64})).toThrow();
  });
  it("preserves verified AV representation length for GET and HEAD",()=>{
    const reply={id:1,status:200,headers:{"content-type":"audio/mp4","content-length":"4"},bodyBase64:"AQIDBA==",setCookies:[]};
    expect(parseNativeApplicationHttpReply(reply).headers["content-length"]).toBe("4");
    expect(parseNativeApplicationHttpReply({...reply,bodyBase64:""},"HEAD").headers["content-length"]).toBe("4");
    expect(parseNativeApplicationHttpReply({...reply,headers:{"content-type":"audio/mp4"}}).headers["content-length"]).toBe("4");
    expect(()=>parseNativeApplicationHttpReply({...reply,headers:{...reply.headers,"content-length":"5"}})).toThrow();
    expect(()=>parseNativeApplicationHttpReply(reply,"HEAD")).toThrow();
    expect(()=>parseNativeApplicationHttpReply({...reply,headers:{"content-type":"text/html","content-length":"4"}})).toThrow();
  });
  it("validates partial AV response metadata against the exact byte span",()=>{
    const reply={id:1,status:206,headers:{"content-type":"video/mp4","content-range":"bytes 2-3/12"},bodyBase64:"AQI=",setCookies:[]};
    expect(parseNativeApplicationHttpReply(reply).headers["content-length"]).toBe("2");
    expect(parseNativeApplicationHttpReply({...reply,bodyBase64:""},"HEAD").headers["content-length"]).toBe("2");
    for(const value of ["bytes 2-4/12","bytes 3-2/12","bytes 11-12/12","bytes 2-3/9007199254740992","invalid"])
      expect(()=>parseNativeApplicationHttpReply({...reply,headers:{...reply.headers,"content-range":value}})).toThrow();
    expect(()=>parseNativeApplicationHttpReply({...reply,headers:{...reply.headers,"content-length":"3"}})).toThrow();
  });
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
