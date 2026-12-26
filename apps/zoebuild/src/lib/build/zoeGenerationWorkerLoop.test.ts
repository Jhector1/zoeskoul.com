import {afterEach,describe,expect,it,vi} from "vitest";
import {startGenerationWorkerLoop,type GenerationWorkerLoop} from "./zoeGenerationWorkerLoop";
const row=(id:string,projectId=id,meta:unknown={})=>({id,projectId,meta});
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
let loops:GenerationWorkerLoop[]=[];
afterEach(async()=>{for(const loop of loops)await loop.stop();loops=[];vi.useRealTimers();});
function fixture(overrides:Partial<Parameters<typeof startGenerationWorkerLoop<ReturnType<typeof row>>>[0]>={}){
  const port={scan:vi.fn(async(_cursor:string)=>[] as ReturnType<typeof row>[]),recover:vi.fn(async(_r:ReturnType<typeof row>)=>{}),advanceVideos:vi.fn(async()=>{}),warn:vi.fn(),now:()=>1000,scanMs:10,maxConcurrent:2,...overrides};
  const loop=startGenerationWorkerLoop(port);loops.push(loop);return {port,loop};
}
describe("independent worker lifecycle",()=>{
  it("serializes storage reconciliation and drains it on shutdown",async()=>{
    vi.useFakeTimers();
    const gate=deferred(),advanceStorage=vi.fn(()=>gate.promise);
    try{
      const {loop}=fixture({advanceStorage});await vi.advanceTimersByTimeAsync(55);
      expect(advanceStorage).toHaveBeenCalledTimes(1);
      let drained=false;const stop=loop.stop().then(()=>{drained=true;});
      await flush();expect(drained).toBe(false);gate.resolve();await stop;expect(drained).toBe(true);
    }finally{gate.resolve();}
  });
  it("scans immediately without web readiness and polls on its own timer",async()=>{vi.useFakeTimers();const f=fixture();await flush();expect(f.port.scan).toHaveBeenCalledTimes(1);await vi.advanceTimersByTimeAsync(10);expect(f.port.scan).toHaveBeenCalledTimes(2);await f.loop.stop();await vi.advanceTimersByTimeAsync(100);expect(f.port.scan).toHaveBeenCalledTimes(2);});
  it("bounds concurrency and drains admitted jobs without canceling",async()=>{vi.useFakeTimers();const gate=deferred();try{const f=fixture({scan:vi.fn(async()=>[row("a"),row("b"),row("c")]),recover:vi.fn(async()=>gate.promise)});await flush();expect(f.port.recover).toHaveBeenCalledTimes(2);expect(f.loop.snapshot().active).toBe(2);const stopped=f.loop.stop();let drained=false;void stopped.then(()=>{drained=true;});await flush();expect(drained).toBe(false);await vi.advanceTimersByTimeAsync(100);expect(f.port.recover).toHaveBeenCalledTimes(2);gate.resolve();await stopped;expect(drained).toBe(true);expect(f.loop.snapshot().active).toBe(0);}finally{gate.resolve();}});
  it("does not claim rows returned by a scan after shutdown",async()=>{const gate=deferred();try{const f=fixture({scan:vi.fn(async()=>{await gate.promise;return [row("a")];})});await flush();const done=f.loop.stop();gate.resolve();await done;expect(f.port.recover).not.toHaveBeenCalled();}finally{gate.resolve();}});
  it("deduplicates project claims locally and respects durable retry times",async()=>{vi.useFakeTimers();const f=fixture({scan:vi.fn(async()=>[row("a","p"),row("b","p"),row("c","q",{recoveryNextAt:1001}),row("d","r")])});await flush();expect(f.port.recover).toHaveBeenCalledTimes(2);expect(f.port.recover).toHaveBeenNthCalledWith(1,row("a","p"));expect(f.port.recover).toHaveBeenNthCalledWith(2,row("d","r"));});
  it("retains scanning after a transient failure",async()=>{vi.useFakeTimers();const scan=vi.fn(async()=>[] as ReturnType<typeof row>[]).mockRejectedValueOnce(Error("db"));const f=fixture({scan});await flush();expect(f.port.warn).toHaveBeenCalledWith("scan");await vi.advanceTimersByTimeAsync(10);expect(scan).toHaveBeenCalledTimes(2);});
  it("waits for active video polling as well as generation",async()=>{const gate=deferred();try{const f=fixture({advanceVideos:vi.fn(async()=>gate.promise)});await flush();const done=f.loop.stop();let drained=false;void done.then(()=>{drained=true;});await flush();expect(drained).toBe(false);gate.resolve();await done;expect(drained).toBe(true);}finally{gate.resolve();}});
});

it("does not block video or generation scans during an original upload and drains the upload on shutdown",async()=>{
 vi.useFakeTimers();const gate=deferred();try{const f=fixture({advanceUploads:vi.fn(async()=>gate.promise)});await flush();
 await vi.advanceTimersByTimeAsync(10);expect(f.port.scan).toHaveBeenCalledTimes(2);expect(f.port.advanceVideos).toHaveBeenCalledTimes(2);expect(f.port.advanceUploads).toHaveBeenCalledTimes(1);
 let drained=false;const done=f.loop.stop();void done.then(()=>{drained=true;});await flush();expect(drained).toBe(false);gate.resolve();await done;expect(drained).toBe(true);}finally{gate.resolve();}
});

it("keeps the replacement lane independent and drains the admitted operation",async()=>{
 vi.useFakeTimers();const gate=deferred();try{const f=fixture({advanceReplacements:vi.fn(async()=>gate.promise),advanceUploads:vi.fn(async()=>{})});await flush();
 await vi.advanceTimersByTimeAsync(10);expect(f.port.scan).toHaveBeenCalledTimes(2);expect(f.port.advanceUploads).toHaveBeenCalledTimes(2);expect(f.port.advanceReplacements).toHaveBeenCalledTimes(1);
 let drained=false;const done=f.loop.stop();void done.then(()=>{drained=true;});await flush();expect(drained).toBe(false);gate.resolve();await done;expect(drained).toBe(true);}finally{gate.resolve();}
});

it("does not block generation scans during email delivery and drains the admitted send on shutdown",async()=>{
 vi.useFakeTimers();const gate=deferred();try{const f=fixture({advanceEmails:vi.fn(async()=>gate.promise)});await flush();
 await vi.advanceTimersByTimeAsync(10);expect(f.port.scan).toHaveBeenCalledTimes(2);expect(f.port.advanceEmails).toHaveBeenCalledTimes(1);
 let drained=false;const done=f.loop.stop();void done.then(()=>{drained=true;});await flush();expect(drained).toBe(false);gate.resolve();await done;expect(drained).toBe(true);}finally{gate.resolve();}
});
