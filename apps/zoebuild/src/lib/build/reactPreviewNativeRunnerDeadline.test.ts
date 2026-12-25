import {test,vi} from "vitest";
import assert from "node:assert/strict";
import {ZOEBUILD_TIMING} from "@zoeskoul/build-executor-contracts";
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({runnerPost:vi.fn(),RunnerHttpError:class extends Error{
  constructor(readonly status:number,message:string,readonly code:string){super(message);}
}}));
import {runnerPost} from "@zoeskoul/platform-server/server/runnerClient";
import {proxyNativeDevelopmentApplicationAtRunner} from "./reactPreviewRunnerClient";
const args={actorKey:"owner",previewId:"preview",buildProjectId:"project",sourceVersion:1,request:{operation:"native-application-http",method:"POST"}};
const response={ok:true,sourceVersion:1,response:{status:200,headers:{},bodyBase64:"",setCookies:[]}};

test("native Web transport passes one bounded deadline and combined cancellation signal",async()=>{
  const runner=vi.mocked(runnerPost);runner.mockClear();runner.mockResolvedValueOnce(response);
  const started=Date.now();const caller=new AbortController();
  assert.deepEqual(await proxyNativeDevelopmentApplicationAtRunner({...args,signal:caller.signal}),response);
  const call=runner.mock.calls[0]!;
  const body=call[2] as {deadlineAtMs:number;request:unknown};
  assert.ok(body.deadlineAtMs>=started+ZOEBUILD_TIMING.nativeHttp.runnerMs);
  assert.ok(body.deadlineAtMs<=Date.now()+ZOEBUILD_TIMING.nativeHttp.runnerMs);
  assert.deepEqual(body.request,args.request);
  assert.ok(call[3]?.signal instanceof AbortSignal);caller.abort();assert.ok(call[3]?.signal?.aborted);
  assert.equal(runner.mock.calls.length,1);
});

test("native Web transport does not dispatch an already cancelled mutation",async()=>{
  const runner=vi.mocked(runnerPost);runner.mockClear();const caller=new AbortController();caller.abort();
  await assert.rejects(proxyNativeDevelopmentApplicationAtRunner({...args,signal:caller.signal}));
  assert.equal(runner.mock.calls.length,0);
});

test("native Web transport does not replay a failed mutation",async()=>{
  const runner=vi.mocked(runnerPost);runner.mockClear();runner.mockRejectedValueOnce(Error("transport failed"));
  await assert.rejects(proxyNativeDevelopmentApplicationAtRunner(args),/transport failed/);
  assert.equal(runner.mock.calls.length,1);
});

test("remaining gateway budget caps the forwarded deadline; exhausted budgets do not dispatch",async()=>{
  const runner=vi.mocked(runnerPost);runner.mockClear();runner.mockResolvedValueOnce(response);
  const budget=ZOEBUILD_TIMING.nativeHttp.replyGraceMs+500;
  const started=Date.now();
  await proxyNativeDevelopmentApplicationAtRunner({...args,remainingRunnerMs:budget});
  const body=runner.mock.calls[0]![2] as {deadlineAtMs:number};
  assert.ok(body.deadlineAtMs>=started+budget&&body.deadlineAtMs<=Date.now()+budget);
  await assert.rejects(proxyNativeDevelopmentApplicationAtRunner({...args,remainingRunnerMs:0}),{status:504});
  assert.equal(runner.mock.calls.length,1);
});
