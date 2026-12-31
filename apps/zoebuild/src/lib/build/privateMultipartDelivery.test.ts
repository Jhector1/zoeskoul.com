import {describe,it,expect} from "vitest";
import {createHash} from "node:crypto";
import {planR2Multipart} from "@zoeskoul/build-application";
import {privateMultipartBytesResponse,readVerifiedMultipartPrefix} from "./privateMultipartDelivery";
import {inspectLargeOriginalMultipart} from "./inspectOriginalMultipart";
const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
const url="https://build.example.test/media";
function fixture(){
 const size=16*1024*1024+13,bytes=new Uint8Array(size);bytes.fill(1);bytes.fill(2,size-13);
 const plan=planR2Multipart(size),parts=Array.from({length:plan.partCount},(_,i)=>{
  const data=bytes.subarray(i*plan.partBytes,(i+1)*plan.partBytes);return {partNumber:i+1,byteLength:data.length,sha256:sha(data),etag:'"'+'a'.repeat(32)+'"'};
 });
 const id={key:"key",writeId:"b".repeat(32),uploadId:"upload",byteLength:size};
 const reads:number[][]=[];
 const store={committedIdentity:async()=>"matching" as const,readRange:async({start,end}:{start:number;end:number})=>{reads.push([start,end]);return bytes.slice(start,end+1);}};
 const input={byteLength:size,mimeType:"video/mp4",filenameStem:"asset_test",requestId:"request"};
 return {size,bytes,parts,id,reads,store,input};
}
describe("owner-authorized verified multipart streaming",()=>{
 it("streams a cross-part video range and verifies each full part",async()=>{
  const f=fixture(),start=f.size-15,end=f.size-11;
  const res=await privateMultipartBytesResponse(new Request(url,{headers:{range:`bytes=${start}-${end}`}}),f.input,f.id,f.parts,f.store);
  expect(res.status).toBe(206);expect(res.headers.get("Content-Range")).toBe(`bytes ${start}-${end}/${f.size}`);
  expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1,1,2,2,2]);expect(f.reads).toEqual([[0,f.size-14],[f.size-13,f.size-1]]);
 });
 it("HEAD and invalid ranges need no body reads",async()=>{
  const f=fixture();const head=await privateMultipartBytesResponse(new Request(url,{method:"HEAD"}),f.input,f.id,f.parts,f.store);
  expect(head.headers.get("Content-Length")).toBe(String(f.size));expect(head.status).toBe(200);
  const bad=await privateMultipartBytesResponse(new Request(url,{headers:{range:`bytes=${f.size}-`}}),f.input,f.id,f.parts,f.store);
  expect(bad.status).toBe(416);expect(f.reads).toEqual([]);
 });
 it("does not emit a corrupt requested part",async()=>{
  const f=fixture();f.bytes[0]=5;
  const response=await privateMultipartBytesResponse(new Request(url,{headers:{range:"bytes=0-1"}}),f.input,f.id,f.parts,f.store);
  await expect(response.arrayBuffer()).rejects.toThrow("BUILD_MEDIA_MULTIPART_DELIVERY_INTEGRITY");
 });
 it("rejects incomplete journal or foreign object before streaming",async()=>{
  const f=fixture();await expect(privateMultipartBytesResponse(new Request(url),f.input,f.id,f.parts.slice(0,1),f.store)).rejects.toThrow("BUILD_MEDIA_MULTIPART_DELIVERY_INTEGRITY");
  await expect(privateMultipartBytesResponse(new Request(url),f.input,f.id,f.parts,{...f.store,committedIdentity:async()=>"different"})).rejects.toThrow("BUILD_MEDIA_MULTIPART_DELIVERY_INTEGRITY");
 });
 it("uses download-only headers and byte ranges for documents",async()=>{
  const f=fixture();const res=await privateMultipartBytesResponse(new Request(url,{headers:{range:"bytes=-2"}}),{...f.input,mimeType:"application/pdf",originalFileName:"A report.pdf"},f.id,f.parts,f.store);
  expect(res.status).toBe(206);expect(res.headers.get("Content-Type")).toBe("application/octet-stream");expect(res.headers.get("Content-Disposition")).toContain("attachment;");expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([2,2]);
 });
});
describe("large original inspection",()=>{
 it("inspects an 80 GiB opaque PDF without reading document bodies",async()=>{
  const size=80*1024**3;let reads=0;const result=await inspectLargeOriginalMultipart({kind:"file",name:"large.pdf",mimeType:"application/pdf",byteLength:size},async(start,end)=>{reads++;expect([start,end]).toEqual([0,4]);return new TextEncoder().encode("%PDF-");});
  expect(reads).toBe(1);expect(result).toEqual({width:null,height:null,durationMs:null});
 });
 it("validates strict UTF-8 across ranges and rejects NUL",async()=>{
  const n=16*1024*1024;const bytes=new Uint8Array(n+2);bytes.fill(65);bytes.set([0xe2,0x82,0xac],n-1);
  const asset={kind:"file" as const,name:"large.txt",mimeType:"text/plain",byteLength:bytes.length};
  const read=async(start:number,end:number)=>bytes.subarray(start,end+1);
  expect(await inspectLargeOriginalMultipart(asset,read)).toEqual({width:null,height:null,durationMs:null});bytes[n]=0;
  await expect(inspectLargeOriginalMultipart(asset,read)).rejects.toThrow("BUILD_PROJECT_FILE_INVALID");
 });
 it("keeps image decoder envelope explicit",async()=>{
  const read=async()=>{throw Error("must not read");};
  await expect(inspectLargeOriginalMultipart({kind:"image",name:"data.png",mimeType:"image/png",byteLength:30*1024**2},read)).rejects.toThrow("BUILD_MEDIA_MULTIPART_INSPECTOR_REQUIRED");
 });
});

it("provides bounded verified prefix evidence without reading later parts",async()=>{
 const f=fixture(),prefix=await readVerifiedMultipartPrefix(f.id,f.parts,f.store,48*1024);
 expect(prefix.length).toBe(48*1024);expect(prefix.every(b=>b===1)).toBe(true);expect(f.reads).toEqual([[0,f.size-14]]);
 f.bytes[100000]=5;await expect(readVerifiedMultipartPrefix(f.id,f.parts,f.store,12)).rejects.toThrow("BUILD_MEDIA_MULTIPART_DELIVERY_INTEGRITY");
});


it("propagates stream cancellation to an in-flight remote range",async()=>{
 const f=fixture();let started!:()=>void,aborted=false;
 const active=new Promise<void>(resolve=>{started=resolve;});
 const store={...f.store,readRange:async(_id:Parameters<typeof f.store.readRange>[0],signal?:AbortSignal):Promise<Uint8Array>=>{
  if(!signal)throw Error("missing cancellation signal");
  return new Promise((_resolve,reject)=>{
   signal.addEventListener("abort",()=>{aborted=true;reject(signal.reason);},{once:true});started();
  });
 }};
 const response=await privateMultipartBytesResponse(new Request(url),f.input,f.id,f.parts,store);
 const reader=response.body!.getReader(),pending=reader.read();
 await active;await reader.cancel();await pending;expect(aborted).toBe(true);
});
