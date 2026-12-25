import {afterEach, test, vi} from "vitest";
import assert from "node:assert/strict";
import {PassThrough} from "node:stream";
import {ZOEBUILD_TIMING as timing} from "@zoeskoul/build-executor-contracts";

const fake=vi.hoisted(()=>({exec:vi.fn(),demux:vi.fn()}));
vi.mock("../docker/dockerClient.js",()=>({docker:{
  getContainer:()=>({exec:fake.exec}),modem:{demuxStream:fake.demux},
}}));
vi.mock("./sharedPreviewRegistry.js",()=>({sharedFullStackPreviews:{}}));
import {openTanstackHmrWorkerInDocker,PrivateHmrRelayError} from "./tanstackPreviewHmrDockerRelay.js";

const BASE="/api/build/projects/project_test/preview/preview_abcd0123/content/0123456789abcdef0123456789abcdef/";
const budget=timing.hmr.relayConnectMs;
function deferred<T>() {
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(yes=>{resolve=yes;});
  return {promise,resolve};
}
function open(onText=vi.fn(),onClose=vi.fn()) {
  return openTanstackHmrWorkerInDocker("a".repeat(64),BASE,onText,onClose,"/");
}
afterEach(()=>{vi.useRealTimers();fake.exec.mockReset();fake.demux.mockReset();});

test("an exec created after expiry never starts a worker",async()=>{
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
  const start=vi.fn(),created=deferred<{start:typeof start}>();
  fake.exec.mockReturnValue(created.promise);
  const rejected=assert.rejects(open(),PrivateHmrRelayError);
  await vi.advanceTimersByTimeAsync(budget);
  await rejected;
  created.resolve({start});
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(start.mock.calls.length,0);
  assert.equal(fake.demux.mock.calls.length,0);
});

test("a late Docker attach is destroyed without installing a relay",async()=>{
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
  const attached=deferred<PassThrough>(),start=vi.fn(()=>attached.promise);
  fake.exec.mockResolvedValue({start});
  const rejected=assert.rejects(open(),PrivateHmrRelayError);
  await vi.advanceTimersByTimeAsync(budget);
  await rejected;
  assert.equal(start.mock.calls.length,1);
  const wire=new PassThrough();attached.resolve(wire);
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(wire.destroyed,true);
  assert.equal(fake.demux.mock.calls.length,0);
});

test("Docker acquisition and worker readiness consume one deadline",async()=>{
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
  const attached=deferred<PassThrough>();
  fake.exec.mockResolvedValue({start:()=>attached.promise});
  const onText=vi.fn(),onClose=vi.fn();
  const rejected=assert.rejects(open(onText,onClose),PrivateHmrRelayError);
  await vi.advanceTimersByTimeAsync(budget-100);
  const wire=new PassThrough();attached.resolve(wire);
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(fake.demux.mock.calls.length,1);
  await vi.advanceTimersByTimeAsync(101);
  await rejected;
  assert.equal(wire.destroyed,true);
  assert.equal(onText.mock.calls.length,0);
  assert.equal(onClose.mock.calls.length,0); // never admitted
});

test("an in-budget worker remains usable and closes once",async()=>{
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
  const wire=new PassThrough();let stdout:PassThrough|undefined;
  fake.exec.mockResolvedValue({start:()=>Promise.resolve(wire)});
  fake.demux.mockImplementation((_wire:PassThrough,out:PassThrough)=>{stdout=out;});
  const onText=vi.fn(),onClose=vi.fn();const result=open(onText,onClose);
  await vi.advanceTimersByTimeAsync(budget/2);
  assert.ok(stdout);
  stdout.write('{"event":"ready"}\n');
  const worker=await result;
  stdout.write(JSON.stringify({event:"text",data:Buffer.from("hello").toString("base64")})+"\n");
  assert.deepEqual(onText.mock.calls,[["hello"]]);
  await vi.advanceTimersByTimeAsync(budget);
  assert.equal(wire.destroyed,false);
  worker.close();worker.close();
  assert.equal(wire.destroyed,true);
  assert.equal(onClose.mock.calls.length,1);
});
