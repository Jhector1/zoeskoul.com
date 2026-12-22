import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {describe,expect,it} from "vitest";
import {readPrivateMediaUpload,publicMediaMetadata,privateMediaBytesResponse} from "./privateMediaTransport";

describe("AI4B4A private media HTTP helpers",()=>{
  it("bounds request bodies without trusting content length",async()=>{
    const raw=Uint8Array.of(1,2,3,4);
    expect(await readPrivateMediaUpload(new Request("https://test.invalid",{method:"POST",body:raw}))).toEqual(raw);
    await expect(readPrivateMediaUpload(new Request("https://test.invalid",{method:"POST",headers:{"content-length":String(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes+1)},body:raw}))).rejects.toMatchObject({status:413});
    await expect(readPrivateMediaUpload(new Request("https://test.invalid",{method:"POST",body:new Uint8Array()}))).rejects.toMatchObject({status:400});
  });
  it("returns safe media listing metadata without object keys or owner ids",()=>{
    const result=publicMediaMetadata({id:"asset_abcdefghijkl",kind:"image",origin:"uploaded",mimeType:"image/png",width:2,height:3,byteLength:91,altText:null},"build-project123");
    expect(result.previewPath).toContain("/media/asset_abcdefghijkl");
    expect(JSON.stringify(result)).not.toContain("objectKey");
  });
});

describe("shared private media bytes",()=>{
  const url="https://test.invalid/media",input={bytes:Uint8Array.of(1,2,3,4,5),mimeType:"video/mp4",filenameStem:"asset_test-video-mobile-v1",requestId:"test"};
  it("serves full bytes and HEAD metadata without exposing a storage location",async()=>{
    const get=privateMediaBytesResponse(new Request(url),input);expect(get.status).toBe(200);expect(new Uint8Array(await get.arrayBuffer())).toEqual(input.bytes);expect(get.headers.get("Cache-Control")).toContain("private, no-store");expect(get.headers.get("Accept-Ranges")).toBe("bytes");
    const head=privateMediaBytesResponse(new Request(url,{method:"HEAD"}),input);expect(head.status).toBe(200);expect(head.headers.get("Content-Length")).toBe("5");expect((await head.arrayBuffer()).byteLength).toBe(0);
  });
  it("handles single and suffix ranges and rejects invalid or multi-range requests",async()=>{
    for(const [range,expected,contentRange] of [["bytes=1-2",[2,3],"bytes 1-2/5"],["bytes=-2",[4,5],"bytes 3-4/5"]] as const){const r=privateMediaBytesResponse(new Request(url,{headers:{range}}),input);expect(r.status).toBe(206);expect([...new Uint8Array(await r.arrayBuffer())]).toEqual(expected);expect(r.headers.get("Content-Range")).toBe(contentRange);}
    for(const range of ["bytes=5-6","bytes=0-1,3-4"]){const r=privateMediaBytesResponse(new Request(url,{headers:{range}}),input);expect(r.status).toBe(416);expect(r.headers.get("Content-Range")).toBe("bytes */5");}
  });
  it("serves images as full bytes and rejects unsafe response metadata",()=>{
    const r=privateMediaBytesResponse(new Request(url,{headers:{range:"bytes=1-2"}}),{...input,mimeType:"image/jpeg"});expect(r.status).toBe(200);expect(r.headers.has("Accept-Ranges")).toBe(false);expect(()=>privateMediaBytesResponse(new Request(url),{...input,filenameStem:'bad"name'})).toThrow();expect(()=>privateMediaBytesResponse(new Request(url),{...input,mimeType:"text/html"})).toThrow();
  });
});

it("never renders opaque project files inline, and preserves the safe original filename",async()=>{
 const data=new TextEncoder().encode("<script>alert(1)</script>");
 const request=new Request("https://test.invalid/media");
 const response=privateMediaBytesResponse(request,{bytes:data,mimeType:"text/plain",filenameStem:"asset_test",originalFileName:"My notes.txt",requestId:"test"});
 expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
 expect(response.headers.get("Content-Disposition")).toBe("attachment; filename*=UTF-8''My%20notes.txt");
 expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
 expect(new Uint8Array(await response.arrayBuffer())).toEqual(data);
 expect(()=>privateMediaBytesResponse(request,{bytes:data,mimeType:"text/plain",filenameStem:"asset_test",originalFileName:"../notes.txt",requestId:"test"})).toThrow();
});

it("bounds each multipart HTTP body independently of the original size",async()=>{
 const url="https://test.invalid/media";
 expect(await readPrivateMediaUpload(new Request(url,{method:"POST",body:Uint8Array.of(1,2,3)}),3)).toEqual(Uint8Array.of(1,2,3));
 await expect(readPrivateMediaUpload(new Request(url,{method:"POST",body:Uint8Array.of(1,2,3,4)}),3)).rejects.toMatchObject({status:413});
});
