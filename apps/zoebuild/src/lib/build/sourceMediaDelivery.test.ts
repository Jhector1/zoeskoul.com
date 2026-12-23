import {describe,expect,it} from "vitest";
import {parseSourceMediaSelection,sourceMediaUrls,supportsSourceMediaDelivery} from "./sourceMediaDelivery";
import {privateMediaBytesResponse} from "./privateMediaTransport";
describe("selected source media delivery",()=>{
 it("has revision-scoped private URLs and refuses ambiguous or unauthorized input shapes",()=>{
  const {previewUrl,downloadUrl}=sourceMediaUrls("project",7,"node");
  expect(parseSourceMediaSelection(`https://example.test${previewUrl}`)).toEqual({sourceVersion:7,nodeId:"node",download:false});
  expect(parseSourceMediaSelection(`https://example.test${downloadUrl}`)).toEqual({sourceVersion:7,nodeId:"node",download:true});
  for(const query of ["&nodeId=other","&objectKey=private","&sourceVersion=8","&download=0"])expect(parseSourceMediaSelection(`https://example.test${previewUrl}${query}`)).toBeNull();
  expect(supportsSourceMediaDelivery("file.pdf","application/pdf")).toBe(true);
  expect(supportsSourceMediaDelivery("file.html","text/html")).toBe(false);
  expect(supportsSourceMediaDelivery("file.mov","video/quicktime")).toBe(false);
 });
 it("preserves safe PDF preview, byte range and download headers",async()=>{
  const input={bytes:Uint8Array.from([37,80,68,70,45]),mimeType:"application/pdf",filenameStem:"source",requestId:"test",sourceFile:{name:"catalog.pdf",download:false}};
  const req=new Request("https://example.test/media",{headers:{range:"bytes=1-2"}});
  const response=privateMediaBytesResponse(req,input);
  expect(response.status).toBe(206);expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([80,68]);
  expect(response.headers.get("content-type")).toBe("application/pdf");expect(response.headers.get("content-disposition")).toContain("inline");expect(response.headers.get("cache-control")).toContain("private, no-store");
  const downloaded=privateMediaBytesResponse(new Request(req.url),{...input,sourceFile:{...input.sourceFile,download:true}});
  expect(downloaded.headers.get("content-disposition")).toContain("attachment");
  expect(()=>privateMediaBytesResponse(req,{...input,mimeType:"text/html",sourceFile:{name:"index.html",download:false}})).toThrow();
 });
});
