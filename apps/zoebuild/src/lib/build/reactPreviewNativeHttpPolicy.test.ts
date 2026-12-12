import {describe,expect,it} from "vitest";
import {nativeMutationOriginAllowed,nativeApplicationSetCookie,nativePreviewRedirect,nativeResponseHasBody,readBoundedNativeBody} from "./reactPreviewNativeHttpPolicy";

const origin="https://p-one.preview.test";
describe("native preview browser boundary",()=>{
  it("rejects missing, null and cross-project mutation origins",()=>{
    for(const method of ["POST","PUT","PATCH","DELETE","OPTIONS"]){
      for(const from of [null,"null","https://p-two.preview.test","https://editor.test"])
        expect(nativeMutationOriginAllowed(method,from,origin)).toBe(false);
      expect(nativeMutationOriginAllowed(method,origin,origin)).toBe(true);
    }
    expect(nativeMutationOriginAllowed("GET",null,origin)).toBe(true);
  });
  it("partitions embedded cookies while retaining auth flags and deletion",()=>{
    expect(nativeApplicationSetCookie("session=x; Path=/; HttpOnly; SameSite=Lax")).toBe("session=x; Path=/; HttpOnly; Secure; SameSite=None; Partitioned");
    expect(nativeApplicationSetCookie("session=; Max-Age=0; Path=/; Secure; Partitioned")).toBe("session=; Max-Age=0; Path=/; Secure; SameSite=None; Partitioned");
    for(const value of ["session=x; Domain=preview.test","__Host-zoebuild-preview-session=x","x=1\r\nSet-Cookie: y=2"])
      expect(()=>nativeApplicationSetCookie(value)).toThrow();
  });
  it("resolves redirects from the actual request path and denies origin escape",()=>{
    expect(nativePreviewRedirect("next",origin,"/orders/123")).toBe("/orders/next");
    expect(nativePreviewRedirect("?page=2",origin,"/orders/123?old=1")).toBe("/orders/123?page=2");
    for(const target of ["//evil.test/","https://p-two.preview.test/","https://p-one.preview.test//evil.test","/.well-known/zoebuild/admit"])
      expect(()=>nativePreviewRedirect(target,origin,"/")).toThrow();
  });
  it("does not supply bodies on bodyless responses",()=>{
    for(const status of [204,205,304])expect(nativeResponseHasBody("GET",status)).toBe(false);
    expect(nativeResponseHasBody("HEAD",200)).toBe(false);
    expect(nativeResponseHasBody("GET",200)).toBe(true);
  });
  it("rejects oversized bodies including those with no Content-Length",async()=>{
    const request=(body:string)=>new Request(origin,{method:"POST",body});
    expect(new TextDecoder().decode(await readBoundedNativeBody(request("abc"),3))).toBe("abc");
    await expect(readBoundedNativeBody(request("abcd"),3)).rejects.toThrow();
    await expect(readBoundedNativeBody(new Request(origin,{method:"POST",body:"a",headers:{"content-length":"99"}}),3)).rejects.toThrow();
  });
});
