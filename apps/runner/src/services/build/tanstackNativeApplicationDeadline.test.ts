import {test,vi} from "vitest";
import assert from "node:assert/strict";
import {Duplex} from "node:stream";
import {ZOEBUILD_TIMING} from "@zoeskoul/build-executor-contracts";
vi.mock("../docker/dockerClient.js",()=>({docker:{getContainer:vi.fn(),modem:{demuxStream:vi.fn((stream:Duplex,stdout:Duplex)=>stream.pipe(stdout))}}}));
import {docker} from "../docker/dockerClient.js";
import {fetchNativeApplicationHttpInsideSandbox,fetchStandaloneBrowserInsideSandbox,retireTanstackHttpWorker,TanstackPreviewTransportError} from "./tanstackPreviewDockerTransport.js";

const request={operation:"native-application-http",method:"GET",path:"/",host:"p-test.localhost",origin:"https://p-test.localhost",accept:"text/html",contentType:"",cookie:"",range:"",serverFn:false,bodyBase64:""};
const timing=ZOEBUILD_TIMING.nativeHttp;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
class Stream extends Duplex {
  writes:string[]=[];
  _read(){}
  _write(chunk:Buffer,_encoding:BufferEncoding,done:(error?:Error|null)=>void){
    this.writes.push(chunk.toString());done();
    const {id}=JSON.parse(chunk.toString());
    this.push(Buffer.from(JSON.stringify({id,status:200,headers:{},bodyBase64:"",setCookies:[]})+"\n"));
  }
}
const isDeadline=(error:unknown)=>error instanceof TanstackPreviewTransportError&&error.stage==="deadline";

test("native HTTP expired budget does not open a Docker worker",async()=>{
  const exec=vi.fn();vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
  await assert.rejects(fetchNativeApplicationHttpInsideSandbox("expired",request,{requestBudgetMs:timing.replyGraceMs}),isDeadline);
  assert.equal(exec.mock.calls.length,0);
});

test("native HTTP opening consumes execution time before wire dispatch",async()=>{
  const stream=new Stream();const id="opening-budget";
  vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>{await sleep(70);return {start:async()=>stream};}} as never);
  const initial=Date.now();const budget=timing.replyGraceMs+500;
  try{
    const result=await fetchNativeApplicationHttpInsideSandbox(id,request,{requestBudgetMs:budget});
    assert.equal(result.status,200);assert.equal(stream.writes.length,1);
    const wire=JSON.parse(stream.writes[0]!);
    assert.ok(wire.deadlineMs<=initial+500+20,"Docker opening must not reset execution budget");
    assert.ok(wire.deadlineMs>initial);
  }finally{await retireTanstackHttpWorker(id);}
});

test("native HTTP expired caller does not dispatch after late shared worker attachment",async()=>{
  const stream=new Stream();const id="late-opening-budget";
  let attach!:()=>void;
  const opened=new Promise<void>(resolve=>{attach=resolve;});
  vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>{await opened;return {start:async()=>stream};}} as never);
  try{
    await assert.rejects(fetchNativeApplicationHttpInsideSandbox(id,request,{requestBudgetMs:timing.replyGraceMs+30}),isDeadline);
    attach();await sleep(30);
    assert.equal(stream.writes.length,0);
    // A caller deadline does not destroy the shared registration or replay the request.
    const result=await fetchNativeApplicationHttpInsideSandbox(id,request,{requestBudgetMs:timing.replyGraceMs+500});
    assert.equal(result.status,200);assert.equal(stream.writes.length,1);
  }finally{attach();await retireTanstackHttpWorker(id);}
});

test("private verification deducts Docker attachment time without changing the approved execution window",async()=>{
 const container="a".repeat(64);const writes:Record<string,unknown>[]=[];
 const stream=new Duplex({read(){},write(chunk,_encoding,done){
   const frame=JSON.parse(chunk.toString());writes.push(frame);done();
   this.push(Buffer.from(JSON.stringify({id:frame.id,status:200,headers:{"content-type":"text/plain"},bodyBase64:"",setCookies:[]})+"\n"));
 }});
 vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>{await sleep(80);return {start:async()=>stream};}} as never);
 const started=Date.now(),limit=ZOEBUILD_TIMING.privateVerification.browserRequestMs;
 try{
   const result=await fetchStandaloneBrowserInsideSandbox(container,{kind:"browser-request",path:"",method:"GET",accept:"text/plain",contentType:"",cookie:"",bodyBase64:""});
   assert.equal(result.status,200);assert.equal(writes.length,1);assert.equal(writes[0]!.operation,"verify-stateful-browser");
   assert.ok(Number(writes[0]!.deadlineMs)<=started+limit+25,"attachment must not restart verification timing");
 }finally{await retireTanstackHttpWorker(container);}
});
