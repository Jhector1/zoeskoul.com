import {test,vi} from "vitest";
import assert from "node:assert/strict";
import {Duplex} from "node:stream";
import {ZOEBUILD_PREVIEW_CAPACITY as capacity,ZOEBUILD_TIMING as timing} from "@zoeskoul/build-executor-contracts";
vi.mock("../docker/dockerClient.js",()=>({docker:{getContainer:vi.fn(),modem:{demuxStream:vi.fn((stream:Duplex,stdout:Duplex)=>stream.pipe(stdout))}}}));
import {docker} from "../docker/dockerClient.js";
import {fetchNativeApplicationHttpInsideSandbox,retireTanstackHttpWorker,TanstackPreviewTransportError} from "./tanstackPreviewDockerTransport.js";
import {TANSTACK_PREVIEW_HTTP_WORKER} from "./tanstackPreviewHttpWorker.js";

const request={operation:"native-application-http",method:"GET",path:"/",host:"p-test.localhost",origin:"https://p-test.localhost",accept:"text/html",contentType:"",cookie:"",range:"",serverFn:false,bodyBase64:""};
const limit=capacity.httpWorkerActive+capacity.httpWorkerQueued;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const stage=(s:string)=>(error:unknown)=>error instanceof TanstackPreviewTransportError&&error.stage===s;
class Stream extends Duplex {
  writes:number[]=[];
  blocked=false;
  unblock?:()=>void;
  constructor(blocked=false){super({writableHighWaterMark:1});this.blocked=blocked;}
  _read(){}
  _write(chunk:Buffer,_encoding:BufferEncoding,done:(error?:Error|null)=>void){
    this.writes.push(JSON.parse(chunk.toString()).id);
    if(this.blocked){this.unblock=()=>{this.blocked=false;done();};}else done();
  }
  reply(id:number){this.push(Buffer.from(JSON.stringify({id,status:200,headers:{},bodyBase64:"",setCookies:[]})+"\n"));}
}

test("canonical policy drives Python executor, admission and RPC limits",()=>{
  assert.ok(TANSTACK_PREVIEW_HTTP_WORKER.includes(`max_workers=${capacity.httpWorkerActive})`));
  assert.ok(TANSTACK_PREVIEW_HTTP_WORKER.includes(`BoundedSemaphore(${limit})`));
  assert.ok(TANSTACK_PREVIEW_HTTP_WORKER.includes(`RPC_SESSION_LIMIT = ${capacity.httpWorkerRpcSessions}`));
  assert.ok(TANSTACK_PREVIEW_HTTP_WORKER.includes(`RPC_SESSION_LIFETIME = ${timing.httpWorker.rpcSessionLifetimeMs/1000}`));
});

test("bounded admission starts before the shared Docker worker attaches",async()=>{
  const id="opening-capacity",stream=new Stream();let attach!:()=>void;
  const start=vi.fn(()=>new Promise<Stream>(resolve=>{attach=()=>resolve(stream);}));
  const exec=vi.fn(async()=>({start}));vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
  const waiting=Array.from({length:limit},()=>fetchNativeApplicationHttpInsideSandbox(id,request).catch(error=>error));
  try{
    await flush();assert.equal(exec.mock.calls.length,1);
    await assert.rejects(fetchNativeApplicationHttpInsideSandbox(id,request),stage("queue_capacity"));
    assert.equal(stream.writes.length,0);
  }finally{await retireTanstackHttpWorker(id);attach();await Promise.all(waiting);await flush();}
  assert.ok(stream.destroyed);assert.equal(stream.writes.length,0);
});

test("expired opening waiters release capacity without attaching or replaying",async()=>{
  const id="opening-expiry",stream=new Stream();let attach!:()=>void;
  vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>({start:()=>new Promise<Stream>(resolve=>{attach=()=>resolve(stream);})})} as never);
  try{
    const waiting=Array.from({length:limit},()=>fetchNativeApplicationHttpInsideSandbox(id,request,{requestBudgetMs:timing.nativeHttp.replyGraceMs+40}));
    await Promise.all(waiting.map(p=>assert.rejects(p,stage("deadline"))));
    const next=fetchNativeApplicationHttpInsideSandbox(id,request);
    attach();await sleep(15);assert.deepEqual(stream.writes,[1]);stream.reply(1);
    assert.equal((await next).status,200);
  }finally{await retireTanstackHttpWorker(id);}
});

test("stream backpressure retains FIFO and never admits unbounded waiting requests",async()=>{
  const id="blocked-pipe",stream=new Stream(true);
  vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>({start:async()=>stream})} as never);
  const first=fetchNativeApplicationHttpInsideSandbox(id,request).catch(error=>error);
  const rest:Promise<unknown>[]=[];
  try{
    await flush();assert.deepEqual(stream.writes,[1]);
    for(let i=0;i<capacity.httpWorkerQueued;i++)rest.push(fetchNativeApplicationHttpInsideSandbox(id,request).catch(error=>error));
    await flush();assert.deepEqual(stream.writes,[1]);
    await assert.rejects(fetchNativeApplicationHttpInsideSandbox(id,request),stage("queue_capacity"));
    stream.unblock!();await sleep(10);assert.equal(stream.writes.length,capacity.httpWorkerActive);
    assert.deepEqual(stream.writes,Array.from({length:capacity.httpWorkerActive},(_,i)=>i+1));
  }finally{await retireTanstackHttpWorker(id);await Promise.all([first,...rest]);}
});

test("execution deadline prevents dispatch during reply grace",async()=>{
  const id="queued-execution-expiry",stream=new Stream(true);
  vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>({start:async()=>stream})} as never);
  const first=fetchNativeApplicationHttpInsideSandbox(id,request).catch(error=>error);
  try{
    await flush();assert.deepEqual(stream.writes,[1]);
    const late=fetchNativeApplicationHttpInsideSandbox(id,request,{requestBudgetMs:timing.nativeHttp.replyGraceMs+40});
    const rejected=assert.rejects(late,stage("deadline"));
    await sleep(80);stream.unblock!();await rejected;assert.deepEqual(stream.writes,[1]);
  }finally{await retireTanstackHttpWorker(id);await first;}
});
