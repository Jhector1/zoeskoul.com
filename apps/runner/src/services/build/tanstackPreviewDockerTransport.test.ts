import { Duplex } from "node:stream";
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
vi.mock("../docker/dockerClient.js",()=>({docker:{
  getContainer:vi.fn(),modem:{demuxStream:vi.fn((stream:Duplex,stdout:Duplex)=>stream.pipe(stdout))},
}}));
import { docker } from "../docker/dockerClient.js";
import {
  fetchTanstackHttpInsideSandbox,
  fetchNativeApplicationHttpInsideSandbox,
  fetchTanstackWorkerReferenceRpcInsideSandbox,
  probeTanstackListenerInsideSandbox,
  probeStandaloneDatabaseInsideSandbox,
  retireTanstackHttpWorker,
  TanstackPreviewTransportError,
  validateTanstackPreviewWorkerReply,
} from "./tanstackPreviewDockerTransport.js";

class FakeDockerStream extends Duplex {
  readonly writes:string[]=[];
  _read() {/* replies are explicitly pushed by the test */}
  _write(chunk:Buffer,_encoding:BufferEncoding,done:(error?:Error|null)=>void) {
    this.writes.push(chunk.toString("utf8"));done();
  }
  reply(value:unknown){this.push(Buffer.from(JSON.stringify(value)+"\n"));}
}

function stage(value: unknown) {
  try {
    validateTanstackPreviewWorkerReply(value);
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(TanstackPreviewTransportError);
    return (error as TanstackPreviewTransportError).stage;
  }
}

describe("TanStack Docker HTTP worker protocol diagnostics", () => {
  it("accepts a matching success envelope", () => {
    expect(validateTanstackPreviewWorkerReply({ id: 1, status: 200 }))
      .toEqual({ id: 1, status: 200 });
  });

  it("correlates multiplexed replies to the exact pending request",()=>{
    expect(validateTanstackPreviewWorkerReply({id:17,status:200},17))
      .toEqual({id:17,status:200});
    expect(stage({id:17,status:200})).toBe("worker_protocol");
  });

  it.each([
    "loopback_connection",
    "vite_request",
    "vite_response",
    "worker_protocol",
  ] as const)("preserves the bounded %s category", expected => {
    expect(stage({ id: 1, error: expected })).toBe(expected);
  });

  it("maps malformed and worker-controlled errors to the protocol category", () => {
    expect(stage({ id: 2, error: "loopback_connection" })).toBe("worker_protocol");
    expect(stage({ id: 1, error: "capability-token-or-user-source" }))
      .toBe("worker_protocol");
    expect(stage("not-an-envelope")).toBe("worker_protocol");
  });

  it("multiplexes correlated replies through one exact-container Docker exec",async()=>{
    const stream=new FakeDockerStream();
    const start=vi.fn(async()=>stream);
    const exec=vi.fn(async()=>({start}));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    const request={method:"GET" as const,path:"/asset.js",headers:{accept:"*/*"},bodyBase64:""};
    const first=fetchTanstackHttpInsideSandbox("container-multiplex",request);
    const second=fetchTanstackHttpInsideSandbox("container-multiplex",{...request,path:"/style.css"});
    await vi.waitFor(()=>expect(stream.writes).toHaveLength(2));
    const ids=stream.writes.map(line=>(JSON.parse(line) as {id:number}).id);
    stream.reply({id:ids[1],status:202,headers:{"content-type":"text/css"},bodyBase64:"",upstreamDurationMs:2});
    stream.reply({id:ids[0],status:200,headers:{"content-type":"application/javascript"},bodyBase64:"",upstreamDurationMs:1});
    await expect(first).resolves.toMatchObject({status:200});
    await expect(second).resolves.toMatchObject({status:202});
    expect(exec).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    await retireTanstackHttpWorker("container-multiplex");
    expect(stream.destroyed).toBe(true);
  });

  it("admits a cold module burst through a bounded six-request worker window",async()=>{
    const container="container-bounded-burst";
    const stream=new FakeDockerStream();
    const exec=vi.fn(async()=>({start:async()=>stream}));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    const request={method:"GET" as const,path:"/asset.js",headers:{accept:"*/*"},bodyBase64:""};
    try {
      const requests=Array.from({length:18},(_,index)=>
        fetchTanstackHttpInsideSandbox(container,{...request,path:`/asset-${index}.js`}));
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(6));
      for(let index=0;index<18;index++){
        const sent=JSON.parse(stream.writes[index]) as {id:number};
        stream.reply({id:sent.id,status:200,headers:{"content-type":"application/javascript"},
          bodyBase64:"",upstreamDurationMs:1});
        if(index<12)await vi.waitFor(()=>expect(stream.writes).toHaveLength(index+7));
      }
      await expect(Promise.all(requests)).resolves.toHaveLength(18);
      expect(exec).toHaveBeenCalledOnce();
    } finally {await retireTanstackHttpWorker(container);}
  });

  it("keeps the admission queue finite and reports capacity separately from protocol",async()=>{
    const container="container-bounded-capacity";
    const stream=new FakeDockerStream();
    vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>({start:async()=>stream})} as never);
    const request={method:"GET" as const,path:"/asset.js",headers:{accept:"*/*"},bodyBase64:""};
    const requests=Array.from({length:103},()=>
      fetchTanstackHttpInsideSandbox(container,request).catch(error=>error));
    try {
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(6));
      await expect(requests[102]).resolves.toMatchObject({stage:"queue_capacity"});
      expect(stream.destroyed).toBe(false);
    } finally {
      await retireTanstackHttpWorker(container);
      await Promise.all(requests);
    }
  });
});

describe("native readiness transport",()=>{
  it("preserves redirects as HTTP responses on the existing worker",async()=>{
    const container="native-readiness-redirect";const stream=new FakeDockerStream();
    const exec=vi.fn(async()=>({start:async()=>stream}));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    try {
      const p=fetchNativeApplicationHttpInsideSandbox(container,{operation:"native-application-http",method:"GET",path:"/",host:"p-test.localhost",origin:"https://p-test.localhost",accept:"text/html",contentType:"",cookie:"",range:"",serverFn:false,bodyBase64:""},{purpose:"readiness",readinessBudgetMs:2000});
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(1));
      expect(JSON.parse(stream.writes[0])).toMatchObject({id:1,operation:"native-application-http",path:"/"});
      stream.reply({id:1,status:302,headers:{location:"/login"},bodyBase64:"",setCookies:[]});
      await expect(p).resolves.toMatchObject({status:302,headers:{location:"/login"}});
      expect(exec).toHaveBeenCalledOnce();
    }finally{await retireTanstackHttpWorker(container);}
  });
});

describe("H10W2C private listener protocol",()=>{
  it("correlates boolean listener replies using the same worker and fixed request grammar",async()=>{
    const container="listener-probe";
    const stream=new FakeDockerStream();
    const exec=vi.fn(async()=>({start:async()=>stream}));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    try {
      const probe=probeTanstackListenerInsideSandbox(container,500);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(1));
      const sent=JSON.parse(stream.writes[0]);
      expect(sent).toEqual({id:1,operation:"probe-listener",timeoutMs:500});
      stream.reply({id:1,listening:false});
      await expect(probe).resolves.toBe(false);
      const ready=probeTanstackListenerInsideSandbox(container,500);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(2));
      stream.reply({id:2,listening:true});
      await expect(ready).resolves.toBe(true);
      expect(exec).toHaveBeenCalledTimes(1);
      const malformed=probeTanstackListenerInsideSandbox(container,500).catch(error=>error);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(3));
      stream.reply({id:3,listening:"true"});
      expect(await malformed).toMatchObject({stage:"worker_protocol"});
      await expect(probeTanstackListenerInsideSandbox(container,1001)).rejects.toMatchObject({stage:"worker_protocol"});
      expect(stream.writes).toHaveLength(3);
    }finally{await retireTanstackHttpWorker(container);}
  });
});

// Simulate the caller deadline, not the actual Python socket timeout.
describe("H10S2 isolated transport deadlines",()=>{
  const request={method:"GET" as const,path:"/asset.js",headers:{accept:"*/*"},bodyBase64:""};
  const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
  function fixture(){
    const stream=new FakeDockerStream();
    const exec=vi.fn(async()=>({start:async()=>stream}));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    return {stream,exec};
  }
  function reply(stream:FakeDockerStream,index:number){
    stream.reply({id:JSON.parse(stream.writes[index]).id,status:200,headers:{"content-type":"text/css"},bodyBase64:"",upstreamDurationMs:1});
  }
  it("bounds Docker exec creation and prevents a late exec from attaching",async()=>{
    vi.useFakeTimers();
    const container="stalled-exec-creation";
    const lateStart=vi.fn();
    let finishCreate:(()=>void)|undefined;
    const exec=vi.fn((_options:{abortSignal:AbortSignal})=>new Promise(resolve=>{
      finishCreate=()=>resolve({start:lateStart});
    }));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    try {
      const startup=probeTanstackListenerInsideSandbox(container,500).catch(error=>error);
      expect(exec).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(24_000);
      expect(await startup).toMatchObject({stage:"docker_exec_create"});
      expect(exec.mock.calls[0][0].abortSignal.aborted).toBe(true);
      finishCreate?.();
      await flush();
      expect(lateStart).not.toHaveBeenCalled();

      const {stream}=fixture();
      const retry=probeTanstackListenerInsideSandbox(container,500);
      await flush();
      stream.reply({id:1,listening:true});
      await expect(retry).resolves.toBe(true);
    } finally {await retireTanstackHttpWorker(container);vi.useRealTimers();}
  });
  it("bounds Docker exec attach even when the Docker client ignores abort",async()=>{
    vi.useFakeTimers();
    const container="stalled-exec-attach";
    const stream=new FakeDockerStream();
    let finishAttach:(()=>void)|undefined;
    const start=vi.fn((_options:{abortSignal:AbortSignal})=>new Promise(resolve=>{
      finishAttach=()=>resolve(stream);
    }));
    vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>({start})} as never);
    try {
      const startup=probeTanstackListenerInsideSandbox(container,500).catch(error=>error);
      await flush();
      await vi.advanceTimersByTimeAsync(24_000);
      expect(await startup).toMatchObject({stage:"docker_exec_attach"});
      expect(start.mock.calls[0][0].abortSignal.aborted).toBe(true);
      finishAttach?.();
      await flush();
      expect(stream.destroyed).toBe(true);
      expect(stream.writes).toHaveLength(0);
    } finally {await retireTanstackHttpWorker(container);vi.useRealTimers();}
  });
  it("retires a shared pending attach without waiting for the Docker RPC",async()=>{
    vi.useFakeTimers();
    const container="retired-exec-attach";
    const stream=new FakeDockerStream();
    let finishAttach:(()=>void)|undefined;
    const start=vi.fn((_options:{abortSignal:AbortSignal})=>new Promise(resolve=>{
      finishAttach=()=>resolve(stream);
    }));
    const exec=vi.fn(async()=>({start}));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    try {
      const first=probeTanstackListenerInsideSandbox(container,500).catch(error=>error);
      const second=fetchTanstackHttpInsideSandbox(container,request).catch(error=>error);
      await flush();
      expect(exec).toHaveBeenCalledOnce();
      await retireTanstackHttpWorker(container);
      expect(await first).toMatchObject({stage:"docker_exec_attach"});
      expect(await second).toMatchObject({stage:"docker_exec_attach"});
      expect(start.mock.calls[0][0].abortSignal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      finishAttach?.();
      await flush();
      expect(stream.destroyed).toBe(true);
      expect(stream.writes).toHaveLength(0);
    } finally {await retireTanstackHttpWorker(container);vi.useRealTimers();}
  });
  it("honors the readiness budget while waiting for a shared worker to attach",async()=>{
    vi.useFakeTimers();
    const container="listener-budget-attach";
    const start=vi.fn(()=>new Promise(()=>{}));
    vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>({start})} as never);
    try {
      const readiness=probeTanstackListenerInsideSandbox(container,250,250).catch(error=>error);
      await flush();
      await vi.advanceTimersByTimeAsync(250);
      expect(await readiness).toMatchObject({stage:"deadline"});
      expect(start).toHaveBeenCalledOnce();
    } finally {await retireTanstackHttpWorker(container);vi.useRealTimers();}
  });
  it("deducts the time spent attaching the worker from the SSR request budget",async()=>{
    vi.useFakeTimers();
    const container="ssr-budget-attach";
    const stream=new FakeDockerStream();
    let now=0;
    const clock=vi.spyOn(performance,"now").mockImplementation(()=>now);
    let finishAttach:(()=>void)|undefined;
    const start=()=>new Promise(resolve=>{finishAttach=()=>resolve(stream);});
    vi.mocked(docker.getContainer).mockReturnValue({exec:async()=>({start})} as never);
    try {
      const ssr=fetchTanstackHttpInsideSandbox(container,request,
        {purpose:"readiness",readinessBudgetMs:250}).catch(error=>error);
      await flush();
      now=180;
      await vi.advanceTimersByTimeAsync(180);
      finishAttach?.();
      await flush();
      expect(stream.writes).toHaveLength(1);
      now=250;
      await vi.advanceTimersByTimeAsync(70);
      expect(await ssr).toMatchObject({stage:"deadline"});
      expect(stream.destroyed).toBe(false);
    } finally {await retireTanstackHttpWorker(container);clock.mockRestore();vi.useRealTimers();}
  });
  it("preserves healthy requests and consumes one correlated late reply",async()=>{
    vi.useFakeTimers();const container="isolated-deadline";const {stream,exec}=fixture();
    try{
      const first=fetchTanstackHttpInsideSandbox(container,request).catch(error=>error);
      await flush();expect(stream.writes).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(12_000);
      const second=fetchTanstackHttpInsideSandbox(container,request);
      await flush();expect(stream.writes).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await first).toMatchObject({stage:"deadline"});expect(stream.destroyed).toBe(false);
      reply(stream,0);reply(stream,1);await expect(second).resolves.toMatchObject({status:200});
      const third=fetchTanstackHttpInsideSandbox(container,request);await flush();reply(stream,2);
      await expect(third).resolves.toMatchObject({status:200});expect(exec).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(48_000);expect(stream.destroyed).toBe(false);
    }finally{await retireTanstackHttpWorker(container);vi.useRealTimers();}
  });
  it("retains timed-out slots and retires a persistently stuck worker",async()=>{
    vi.useFakeTimers();const container="bounded-deadlines";const {stream}=fixture();
    try{
      const operations=Array.from({length:32},()=>fetchTanstackHttpInsideSandbox(container,request).catch(error=>error));
      await flush();expect(stream.writes).toHaveLength(6);
      await vi.advanceTimersByTimeAsync(24_000);
      for(const result of await Promise.all(operations))expect(result).toMatchObject({stage:"deadline"});
      expect(stream.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(24_000);expect(stream.destroyed).toBe(true);
    }finally{await retireTanstackHttpWorker(container);vi.useRealTimers();}
  });
  it("rejects an unknown reply and never replays outstanding requests",async()=>{
    const container="unknown-deadline-reply";const {stream}=fixture();
    try{
      const p=fetchTanstackHttpInsideSandbox(container,request).catch(error=>error);
      await flush();expect(stream.writes).toHaveLength(1);
      stream.reply({id:999,status:200});expect(await p).toMatchObject({stage:"worker_protocol"});
      expect(stream.destroyed).toBe(true);expect(stream.writes).toHaveLength(1);
    }finally{await retireTanstackHttpWorker(container);}
  });
});


describe("U18G8C internal reference RPC transport",()=>{
  const container="a".repeat(64);
  const valid={status:200,headers:{"content-type":"application/json","x-tss-serialized":"true"},
    bodyBase64:Buffer.from('{"public":true}').toString("base64")};
  function fixture(){
    const stream=new FakeDockerStream();
    const exec=vi.fn(async()=>({start:async()=>stream}));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    return {stream,exec};
  }
  it("uses the same correlated worker and fixed reference request",async()=>{
    const {stream,exec}=fixture();
    try{
      const probe=probeTanstackListenerInsideSandbox(container,500);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(1));
      stream.reply({id:1,listening:true});expect(await probe).toBe(true);
      const rpc=fetchTanstackWorkerReferenceRpcInsideSandbox(container);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(2));
      expect(JSON.parse(stream.writes[1])).toEqual({id:2,method:"GET",
        path:"/_serverFn/d7d1301c09c53b5497b047b58498a2306f5c4674e7c042aed9674da299432ebb",
        headers:{accept:"*/*"},bodyBase64:"",applicationRpc:"tanstack-worker-reference-get-v1"});
      stream.reply({id:2,...valid});
      await expect(rpc).resolves.toMatchObject({status:200,bodyBase64:valid.bodyBase64,
        headers:{"content-type":"application/json","cache-control":"no-store","x-tss-serialized":"true"}});
      expect(exec).toHaveBeenCalledTimes(1);
    }finally{await retireTanstackHttpWorker(container);}
  });
  it.each([
    {status:201},{status:302},{headers:{"content-type":"application/json"}},
    {headers:{...valid.headers,"set-cookie":"fixture=1"}},
    {headers:{...valid.headers,"x-tss-raw":"true"}},
    {headers:{...valid.headers,"content-type":"text/html"}},
    {bodyBase64:Buffer.from('[]').toString("base64")},
    {bodyBase64:Buffer.from('not json').toString("base64")},
    {bodyBase64:Buffer.from(' '.repeat(16385)).toString("base64")},
  ])("rejects invalid reference response %#",async(change)=>{
    const {stream}=fixture();
    try{
      const rpc=fetchTanstackWorkerReferenceRpcInsideSandbox(container).catch(e=>e);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(1));
      stream.reply({id:1,...valid,...change});
      expect(await rpc).toMatchObject({stage:"worker_protocol"});
    }finally{await retireTanstackHttpWorker(container);}
  });
  it("rejects the reference protocol at the ordinary transport entry point before Docker I/O",async()=>{
    vi.mocked(docker.getContainer).mockClear();
    await expect(fetchTanstackHttpInsideSandbox(container,{method:"GET",path:"/",headers:{accept:"*/*"},
      bodyBase64:"",applicationRpc:"tanstack-worker-reference-get-v1"} as never)).rejects.toMatchObject({stage:"worker_protocol"});
    expect(docker.getContainer).not.toHaveBeenCalled();
  });
  it("rejects noncanonical container identities before Docker I/O",async()=>{
    vi.mocked(docker.getContainer).mockClear();
    await expect(fetchTanstackWorkerReferenceRpcInsideSandbox("container-alias")).rejects.toMatchObject({stage:"worker_protocol"});
    expect(docker.getContainer).not.toHaveBeenCalled();
  });
});


describe("Private database connectivity probe protocol",()=>{
  it("correlates only boolean readiness evidence and uses the existing worker",async()=>{
    const container="database-probe";
    const stream=new FakeDockerStream();
    const exec=vi.fn(async()=>({start:async()=>stream}));
    vi.mocked(docker.getContainer).mockReturnValue({exec} as never);
    try{
      const first=probeStandaloneDatabaseInsideSandbox(container,2000);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(1));
      const request=JSON.parse(stream.writes[0]!);
      expect(Object.keys(request).sort()).toEqual(["deadlineMs","id","operation"]);
      expect(request).toMatchObject({id:1,operation:"probe-application-database"});
      expect(request.deadlineMs).toBeGreaterThan(Date.now());
      stream.reply({id:1,databaseReady:false});
      await expect(first).resolves.toBe(false);
      const second=probeStandaloneDatabaseInsideSandbox(container,2000);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(2));
      stream.reply({id:2,databaseReady:true});
      await expect(second).resolves.toBe(true);
      const invalid=probeStandaloneDatabaseInsideSandbox(container,2000).catch(error=>error);
      await vi.waitFor(()=>expect(stream.writes).toHaveLength(3));
      stream.reply({id:3,databaseReady:true,secret:"unexpected"});
      expect(await invalid).toMatchObject({stage:"worker_protocol"});
      expect(exec).toHaveBeenCalledOnce();
    }finally{await retireTanstackHttpWorker(container);}
  });
});
