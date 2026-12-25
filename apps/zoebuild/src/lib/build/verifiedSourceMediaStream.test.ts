import {createHash} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {verifiedSourceMediaResponse} from "./verifiedSourceMediaStream";
import {ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";

const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const bytes=Uint8Array.from({length:ZOEBUILD_MEDIA_LIMITS.sourceMediaChunkBytes*2+17},(_,i)=>i%251);
const sha256=createHash("sha256").update(bytes).digest("hex");
const asset={...scope,assetId:"asset_test123",mimeType:"video/mp4",byteLength:bytes.length,sha256,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/asset_test123/${sha256}`};
const input={byteLength:bytes.length,mimeType:asset.mimeType,filenameStem:"source",requestId:"test",sourceFile:{name:"movie.mp4",download:false}};
const url="https://example.test/media";
async function* chunks(data=bytes){for(let start=0;start<data.length;start+=8191)yield data.subarray(start,start+8191);}
const serve=(req:Request,data=bytes)=>verifiedSourceMediaResponse(req,input,scope,asset,()=>chunks(data));

describe("managed source media verified streaming",()=>{
 it("verifies and streams the complete original in bounded chunks",async()=>{
  const response=await serve(new Request(url));expect(response.status).toBe(200);expect(response.headers.get("content-length")).toBe(String(bytes.length));
  const reader=response.body!.getReader();const output:Uint8Array[]=[];
  for(;;){const {done,value}=await reader.read();if(done)break;expect(value.length).toBeLessThanOrEqual(ZOEBUILD_MEDIA_LIMITS.sourceMediaChunkBytes);output.push(value);}
  expect(Buffer.concat(output)).toEqual(Buffer.from(bytes));
 });
 it("supports cross-chunk, suffix and open-ended ranges",async()=>{
  for(const [range,start,end] of [["bytes=8100-8300",8100,8300],["bytes=-19",bytes.length-19,bytes.length-1],[`bytes=${bytes.length-10}-`,bytes.length-10,bytes.length-1]] as const){
   const response=await serve(new Request(url,{headers:{range}}));expect(response.status).toBe(206);expect(response.headers.get("content-range")).toBe(`bytes ${start}-${end}/${bytes.length}`);expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.slice(start,end+1));
  }
 });
 it("does not release a range when bytes outside that range are corrupt",async()=>{
  const corrupt=bytes.slice();corrupt[corrupt.length-1]^=1;
  await expect(serve(new Request(url,{headers:{range:"bytes=0-9"}}),corrupt)).rejects.toThrow("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
  await expect(serve(new Request(url),bytes.subarray(0,-1))).rejects.toThrow("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
  await expect(serve(new Request(url),new Uint8Array(bytes.length+1))).rejects.toThrow("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
 });
 it("rejects forged ownership and invalid range without reading object storage",async()=>{
  const read=vi.fn(()=>chunks());
  await expect(verifiedSourceMediaResponse(new Request(url),input,{...scope,ownerId:"other_owner"},asset,read)).rejects.toThrow();
  const response=await verifiedSourceMediaResponse(new Request(url,{headers:{range:`bytes=${bytes.length}-`}}),input,scope,asset,read);
  expect(response.status).toBe(416);expect(read).not.toHaveBeenCalled();
 });
 it("bounds pending streams and releases the slot on cancellation",async()=>{
  const responses:Response[]=[];
  try{
   for(let i=0;i<ZOEBUILD_MEDIA_LIMITS.sourceMediaConcurrentReads;i++)responses.push(await serve(new Request(url)));
   await expect(serve(new Request(url))).rejects.toThrow("BUILD_MEDIA_DELIVERY_BUSY");
   await responses.shift()!.body!.cancel();
   const head=await serve(new Request(url,{method:"HEAD"}));expect(head.status).toBe(200);expect(head.body).toBeNull();
  }finally{await Promise.all(responses.map(r=>r.body!.cancel()));}
 });
 it("cleans up on abort and never releases unverified bytes",async()=>{
  const control=new AbortController();
  await expect(verifiedSourceMediaResponse(new Request(url,{signal:control.signal}),input,scope,asset,async function*(){yield bytes.subarray(0,10);control.abort();yield bytes.subarray(10);})).rejects.toThrow();
  const response=await serve(new Request(url));await response.body!.cancel();
 });
});

it("inherits the verified delivery cancellation budget without exposing bytes",async()=>{
 const stop=new AbortController();stop.abort();const read=vi.fn(()=>chunks());
 await expect(verifiedSourceMediaResponse(new Request(url),input,scope,asset,read,stop.signal)).rejects.toThrow();
 expect(read).not.toHaveBeenCalled();
 const live=new AbortController();const response=await verifiedSourceMediaResponse(new Request(url),input,scope,asset,()=>chunks(),live.signal);
 live.abort();await expect(response.arrayBuffer()).rejects.toThrow();
});
