import { test } from "vitest";
import assert from "node:assert/strict";
import { ZOEBUILD_TIMING } from "@zoeskoul/build-executor-contracts";
import { createReplacementReadPoll,replacementReadBackoff,replacementRetryAfter } from "./projectImageReplacementPolling";
const p=ZOEBUILD_TIMING.replacementRead;
const settle=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
function clock(){
  let time=0, id=0;
  const tasks=new Map<number,{fn:()=>void,at:number}>();
  return {now:()=>time, count:()=>tasks.size, schedule:(fn:()=>void,ms:number)=>{tasks.set(++id,{fn,at:time+ms});return id as unknown as ReturnType<typeof setTimeout>;},cancel:(handle:ReturnType<typeof setTimeout>)=>{tasks.delete(handle as unknown as number);},
    advance:async(ms:number)=>{const end=time+ms;while(true){const first=[...tasks.entries()].sort((a,b)=>a[1].at-b[1].at)[0];if(!first||first[1].at>end)break;time=first[1].at;tasks.delete(first[0]);first[1].fn();await settle();}time=end;await settle();}};
}
test("transient gateway failures back off, respect Retry-After, and stop at the retry limit",()=>{
  assert.equal(replacementReadBackoff({status:502},1,()=>0).delayMs,p.retryBaseMs);
  assert.equal(replacementReadBackoff({status:502},p.maxConsecutiveFailures,()=>0).automatic,false);
  assert.equal(replacementReadBackoff({status:403},1).automatic,false);
  assert.equal(replacementReadBackoff({status:404},1).automatic,false);
  assert.equal(replacementReadBackoff({status:200},1).automatic,false);
  assert.equal(replacementReadBackoff({status:429,retryAfterMs:90_000},1).delayMs,90_000);
  assert.equal(replacementRetryAfter("120"),120_000);
});
test("persistent 502s stop polling and focus cannot bypass backoff",async()=>{
  const c=clock();let calls=0;
  const poll=createReplacementReadPoll({...c,visible:()=>true,random:()=>0,onFailure:()=>{},read:async()=>{calls++;throw {status:502};}});
  poll.start();await c.advance(0);assert.equal(calls,1);
  poll.wake(true);await c.advance(p.retryBaseMs-1);assert.equal(calls,1);
  await c.advance(p.retryMaxMs*p.maxConsecutiveFailures);assert.equal(calls,p.maxConsecutiveFailures);assert.equal(c.count(),0);
  poll.wake();await c.advance(0);assert.equal(calls,p.maxConsecutiveFailures);
  poll.wake(true);await c.advance(0);assert.equal(calls,p.maxConsecutiveFailures+1);poll.dispose();assert.equal(c.count(),0);
});
test("hidden and disposed observers cancel owned reads without overlapping",async()=>{
  const c=clock();let visible=true,calls=0,signal:AbortSignal|undefined,finish:((n:number|null)=>void)|undefined;
  const poll=createReplacementReadPoll({...c,visible:()=>visible,onFailure:()=>{},read:async s=>{calls++;signal=s;return new Promise<number|null>(resolve=>{finish=resolve;});}});
  poll.start();await c.advance(0);assert.equal(calls,1);poll.wake();await c.advance(0);assert.equal(calls,1);
  visible=false;poll.visibilityChanged();assert.equal(signal?.aborted,true);visible=true;poll.visibilityChanged();await c.advance(0);assert.equal(calls,1);
  finish?.(10);await settle();await c.advance(0);assert.equal(calls,2);poll.dispose();assert.equal(signal?.aborted,true);finish?.(10);await settle();assert.equal(c.count(),0);
});
