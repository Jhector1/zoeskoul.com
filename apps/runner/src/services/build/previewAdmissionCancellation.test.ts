import { test } from "vitest";
import assert from "node:assert/strict";
import { PreviewStartCoordinator } from "./previewAdmissionPolicy.js";
import { SharedFullStackPreviewRegistry } from "./sharedPreviewRegistry.js";
import { sharedPreviewStartCoordinator } from "./sharedPreviewRuntimeState.js";
import { ZOEBUILD_PREVIEW_CAPACITY, ZOEBUILD_TIMING } from "@zoeskoul/build-executor-contracts";

function deferred() { let release!: () => void; const promise=new Promise<void>(resolve=>{release=resolve;}); return {promise,release}; }

test("startup limits consume the canonical capacity and independent waiting deadline",()=>{
  assert.equal(sharedPreviewStartCoordinator.snapshot().limit,ZOEBUILD_PREVIEW_CAPACITY.maxAdmittedStarts);
  assert.equal(sharedPreviewStartCoordinator.snapshot().maxWaitMs,ZOEBUILD_TIMING.startup.queueWaitMs);
});
test("queued abort immediately frees only its own admission and preserves FIFO",async()=>{
  const queue=new PreviewStartCoordinator(3,10_000), hold=deferred(), order:string[]=[];
  const active=queue.run(async()=>{await hold.promise;order.push("active");});
  const controller=new AbortController();
  const canceled=queue.run(async()=>{throw Error("must not run");},controller.signal);
  const rejection=assert.rejects(canceled,/Preview cancelled/);
  const next=queue.run(async()=>{order.push("next");});
  try {
    assert.equal(queue.snapshot().admitted,3);
    controller.abort();await rejection;
    assert.equal(queue.snapshot().admitted,2);
    const tail=queue.run(async()=>{order.push("tail");});
    hold.release();await Promise.all([active,next,tail]);
    assert.deepEqual(order,["active","next","tail"]);
  } finally {hold.release();await Promise.allSettled([active,next,canceled]);}
  assert.equal(queue.snapshot().admitted,0);
});
test("abort after dispatch never transfers a running slot before cleanup settles",async()=>{
  const queue=new PreviewStartCoordinator(2,10_000), hold=deferred(), entered=deferred();
  const controller=new AbortController();let nextRan=false;
  const active=queue.run(async()=>{entered.release();await hold.promise;},controller.signal);
  await entered.promise;
  const next=queue.run(async()=>{nextRan=true;});
  try {
    controller.abort();await Promise.resolve();
    assert.equal(queue.snapshot().executing,1);assert.equal(nextRan,false);
  } finally {hold.release();await Promise.all([active,next]);}
  assert.equal(nextRan,true);
});
test("pre-aborted and dispatch-to-work aborted starts allocate no work",async()=>{
  const queue=new PreviewStartCoordinator(2,10_000), controller=new AbortController();
  const first=queue.run(async()=>{throw Error("must not run");},controller.signal);
  controller.abort();await assert.rejects(first,/Preview cancelled/);
  await assert.rejects(queue.run(async()=>{throw Error("must not run");},controller.signal),/Preview cancelled/);
  assert.equal(queue.snapshot().admitted,0);
});
test("waiting deadline removes expired entry without releasing running slot",async()=>{
  const queue=new PreviewStartCoordinator(2,25),hold=deferred();
  const active=queue.run(()=>hold.promise);
  try {
    await assert.rejects(queue.run(async()=>{throw Error("must not run");}),/wait timed out/);
    assert.equal(queue.snapshot().admitted,1);
  } finally {hold.release();await active;}
  assert.equal(queue.snapshot().admitted,0);
});
test("repeated canceled waiting entries do not accumulate behind a blocked start",async()=>{
  const queue=new PreviewStartCoordinator(2,10_000),hold=deferred();
  const active=queue.run(()=>hold.promise);
  try {
    for(let i=0;i<100;i++){
      const controller=new AbortController();
      const queued=queue.run(async()=>{throw Error("must not run");},controller.signal);
      controller.abort();await assert.rejects(queued,/Preview cancelled/);
      assert.equal(queue.snapshot().admitted,1);
    }
  } finally {hold.release();await active;}
  assert.equal(queue.snapshot().admitted,0);
});
test("a failed expired teardown is retained but does not block later verified cleanup",async()=>{
  const registry=new SharedFullStackPreviewRegistry();let fail=true;
  const identity={sourceFingerprint:"source",dependencyFingerprint:"dependencies",runtimeImageId:`sha256:${"a".repeat(64)}`,fingerprint:"identity"};
  const add=(id:string,close:()=>Promise<void>)=>registry.register({id,ownerKey:"owner",buildProjectId:id,sourceVersion:1,identity,containerId:`container-${id}`,basePath:`/content/${id}/`,createdAt:0,lastActivityAt:0,close});
  add("blocked",async()=>{if(fail)throw Error("teardown unverified");});
  add("expired",async()=>{});
  await assert.rejects(registry.sweep(100,50,1000),/teardown unverified/);
  assert.ok(registry.get("blocked"));assert.equal(registry.get("expired"),null);assert.equal(registry.count(),1);
  fail=false;await registry.sweep(100,50,1000);assert.equal(registry.count(),0);
});
test("queue full and work failure never bypass FIFO or leak admission",async()=>{
  const queue=new PreviewStartCoordinator(2,10_000),hold=deferred();const order:string[]=[];
  const first=queue.run(async()=>{await hold.promise;order.push("first");throw Error("startup failed");});
  const failure=assert.rejects(first,/startup failed/);
  const second=queue.run(async()=>{order.push("second");return "ready";});
  try {
    await assert.rejects(queue.run(async()=>{throw Error("must not run");}),/queue is full/);
    assert.equal(queue.snapshot().admitted,2);
  } finally {hold.release();await failure;}
  assert.equal(await second,"ready");assert.deepEqual(order,["first","second"]);assert.equal(queue.snapshot().admitted,0);
});
