import {test} from "vitest";
import assert from "node:assert/strict";
import {createZoeBuildRequestBudget} from "./zoebuildRequestBudget";
import {readBoundedRequestBody} from "../commerce/readBoundedRequestBody";

const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
test("a canceled request never dispatches its read",async()=>{
  const parent=new AbortController();parent.abort();let calls=0;
  const budget=createZoeBuildRequestBudget(parent.signal,1000);
  await assert.rejects(budget.wait(async()=>{calls++;}),{status:408});assert.equal(calls,0);
});
test("abort abandons only observation and observes the late underlying rejection",async()=>{
  const parent=new AbortController(),budget=createZoeBuildRequestBudget(parent.signal,1000);
  let rejectRead!:(error:Error)=>void;let dispatched!:()=>void;
  const entered=new Promise<void>(resolve=>{dispatched=resolve;});
  const wait=budget.wait(()=>new Promise<void>((_resolve,reject)=>{rejectRead=reject;dispatched();}));
  await entered;parent.abort();await assert.rejects(wait,{status:408});
  rejectRead(Error("late query error"));await sleep(0);
  assert.throws(()=>budget.remaining(),{status:408});
});
test("a hung observation expires at the absolute budget without a new deadline",async()=>{
  const budget=createZoeBuildRequestBudget(new AbortController().signal,40);
  // AbortSignal.timeout uses an unref'ed timer; keep this isolated test alive.
  const keepAlive=setTimeout(()=>{},250);
  try{
    const first=budget.remaining();await budget.wait(()=>sleep(5));
    assert.ok(budget.remaining()<=first);
    await assert.rejects(budget.wait(()=>new Promise<void>(()=>{})),{status:504});
    assert.throws(()=>budget.remaining(),{status:504});
  }finally{clearTimeout(keepAlive);}
});
test("aborted body collection releases its lock even when underlying cancel hangs",async()=>{
  const parent=new AbortController();let cancels=0;
  const body=new ReadableStream<Uint8Array>({pull:()=>new Promise<void>(()=>{}),cancel(){cancels++;return new Promise<void>(()=>{});}});
  const pending=readBoundedRequestBody(new Response(body),16,{signal:parent.signal});
  parent.abort();await assert.rejects(pending);assert.equal(cancels,1);assert.equal(body.locked,false);
});
test("bounded body reader preserves exact bytes and rejects overflow with a signal",async()=>{
  const signal=new AbortController().signal;
  assert.deepEqual(await readBoundedRequestBody(new Response("abc"),3,{signal}),new Uint8Array([97,98,99]));
  assert.equal(await readBoundedRequestBody(new Response("abcd"),3,{signal}),null);
});
