import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {ZOEBUILD_WORKER_RESULT_LIMITS,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {pruneTanstackWorkerResults,readTanstackWorkerResult,tanstackWorkerResultIdentity,WORKER_RESULT_MAX_AGE_MS,writeTanstackWorkerResult} from "./tanstackWorkerResultJournal.js";

let root:string;
const actor=`u:${"a".repeat(64)}`,requestId="11111111-1111-4111-8111-111111111111";
const request={protocolVersion:1,operation:"production-build",buildProjectId:"project-fixture",sourceVersion:0,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"}]} satisfies ProductionBuildJobRequestV1;
beforeEach(async()=>{root=await fs.mkdtemp(path.join(os.tmpdir(),"worker-result-"));});
afterEach(async()=>{await fs.rm(root,{recursive:true,force:true});});

describe("durable Worker result reconciliation",()=>{
  it("round-trips the exact owner, request and zero-version verification result",async()=>{
    const identity=tanstackWorkerResultIdentity(actor,requestId,request),result={protocolVersion:1,sourceVersion:0,artifact:{sha256:"b".repeat(64)}};
    await writeTanstackWorkerResult(root,identity,result,10_000);
    await expect(readTanstackWorkerResult(root,identity,10_001)).resolves.toEqual(result);
    const stat=await fs.stat(path.join(root,".zoebuild-worker-results-v1",`${requestId}.json`));expect(stat.isFile()).toBe(true);
    await expect(readTanstackWorkerResult(root,tanstackWorkerResultIdentity(`u:${"c".repeat(64)}`,requestId,request),10_001)).rejects.toThrow("identity mismatch");
    await expect(readTanstackWorkerResult(root,tanstackWorkerResultIdentity(actor,requestId,{...request,sourceVersion:1}),10_001)).rejects.toThrow("identity mismatch");
  });
  it("expires old results instead of replaying stale export authority",async()=>{
    const identity=tanstackWorkerResultIdentity(actor,requestId,request);await writeTanstackWorkerResult(root,identity,{ok:true},1_000);
    await expect(readTanstackWorkerResult(root,identity,1_000+WORKER_RESULT_MAX_AGE_MS+1)).resolves.toBeNull();
    await expect(fs.lstat(path.join(root,".zoebuild-worker-results-v1",`${requestId}.json`))).rejects.toMatchObject({code:"ENOENT"});
  });
  it("accepts an exact concurrent replay but rejects conflicting receipt bytes",async()=>{
    const identity=tanstackWorkerResultIdentity(actor,requestId,request);await writeTanstackWorkerResult(root,identity,{ok:true},1_000);
    await expect(writeTanstackWorkerResult(root,identity,{ok:true},1_000)).resolves.toBeUndefined();
    await expect(writeTanstackWorkerResult(root,identity,{ok:false},1_000)).rejects.toThrow("conflict");
  });
});

it("prunes only expired validated receipts, not an unexpired receipt with an old filesystem timestamp",async()=>{
  const identity=tanstackWorkerResultIdentity(actor,requestId,request),now=Date.now();
  await writeTanstackWorkerResult(root,identity,{ok:true},now);
  const file=path.join(root,".zoebuild-worker-results-v1",`${requestId}.json`);
  await fs.utimes(file,new Date(0),new Date(0));
  await pruneTanstackWorkerResults(root,now);
  expect(await readTanstackWorkerResult(root,identity,now)).toEqual({ok:true});
  await pruneTanstackWorkerResults(root,now+WORKER_RESULT_MAX_AGE_MS+1);
  expect(await readTanstackWorkerResult(root,identity,now+WORKER_RESULT_MAX_AGE_MS+1)).toBeNull();
});


it("never replays a transient browser receipt, but retains its identity fence until a fresh terminal result",async()=>{
  const identity=tanstackWorkerResultIdentity(actor,requestId,request),artifactSha256="b".repeat(64);
  for(const browserDiagnostic of ["BROWSER_RENDERER_BUSY","BROWSER_RENDERER_UNAVAILABLE","BROWSER_VERIFICATION_DEADLINE"]){
    const transient={artifact:{sha256:artifactSha256},runtimeSmoke:{state:"failed",stage:"browser",artifactSha256,browserDiagnostic}};
    await writeTanstackWorkerResult(root,identity,transient,10_000);
    expect(await readTanstackWorkerResult(root,identity,10_001)).toBeNull();
    await expect(readTanstackWorkerResult(root,tanstackWorkerResultIdentity(`u:${"c".repeat(64)}`,requestId,request),10_001)).rejects.toThrow("identity mismatch");
    await expect(writeTanstackWorkerResult(root,tanstackWorkerResultIdentity(actor,requestId,{...request,sourceVersion:1}),transient,10_001)).rejects.toThrow("identity mismatch");
    await pruneTanstackWorkerResults(root,10_001);
  }
  const success={artifact:{sha256:artifactSha256},runtimeSmoke:{state:"passed",artifactSha256,browserSmoke:"passed"}};
  await writeTanstackWorkerResult(root,identity,success,10_002);
  expect(await readTanstackWorkerResult(root,identity,10_003)).toEqual(success);
  await expect(writeTanstackWorkerResult(root,identity,{ok:false},10_003)).rejects.toThrow("conflict");
});
it("replays deterministic browser failure and expires direct export tickets",async()=>{
  const identity=tanstackWorkerResultIdentity(actor,requestId,request);
  const failure={runtimeSmoke:{state:"failed",stage:"browser",browserDiagnostic:"BROWSER_PAGE_EXCEPTION"}};
  await writeTanstackWorkerResult(root,identity,failure,1_000);
  expect(await readTanstackWorkerResult(root,identity,1_001)).toEqual(failure);
  const other=tanstackWorkerResultIdentity(actor,"22222222-2222-4222-8222-222222222222",request);
  await writeTanstackWorkerResult(root,other,{dependencyExportTicket:{expiresAtMs:2_000}},1_000);
  expect(await readTanstackWorkerResult(root,other,2_000)).toBeNull();
});

it("keeps exact identity while allowing recovery of a transient health receipt",async()=>{
  const identity=tanstackWorkerResultIdentity(actor,requestId,request),artifactSha256="b".repeat(64);
  const transient={artifact:{sha256:artifactSha256},runtimeSmoke:{state:"failed",stage:"health",artifactSha256,healthDiagnostic:"HEALTH_TRANSPORT_BUSY"}};
  await writeTanstackWorkerResult(root,identity,transient,10_000);
  expect(await readTanstackWorkerResult(root,identity,10_001)).toBeNull();
  await expect(readTanstackWorkerResult(root,tanstackWorkerResultIdentity(actor,requestId,{...request,sourceVersion:1}),10_001)).rejects.toThrow("identity mismatch");
  const legacy={...transient,runtimeSmoke:{...transient.runtimeSmoke,healthDiagnostic:"HEALTH_ENDPOINT_STATUS"}};
  await writeTanstackWorkerResult(root,identity,legacy,10_001);
  expect(await readTanstackWorkerResult(root,identity,10_002)).toBeNull();
  const failure={artifact:{sha256:artifactSha256},runtimeSmoke:{state:"failed",stage:"health",artifactSha256,healthDiagnostic:"HEALTH_ENDPOINT_NOT_FOUND"}};
  await writeTanstackWorkerResult(root,identity,failure,10_002);
  expect(await readTanstackWorkerResult(root,identity,10_003)).toEqual(failure);
});


it("writes the same JSON identity envelope and hashes Unicode and escaped content exactly",async()=>{
  const identity=tanstackWorkerResultIdentity(actor,requestId,request),result={value:"café — \"\n",nested:["",null,42]};
  await writeTanstackWorkerResult(root,identity,result,1000);
  const raw=await fs.readFile(path.join(root,".zoebuild-worker-results-v1",`${requestId}.json`),"utf8");
  expect(JSON.parse(raw).result).toEqual(result);
  expect(Buffer.byteLength(raw)).toBeLessThan(ZOEBUILD_WORKER_RESULT_LIMITS.recordBytes);
  await expect(readTanstackWorkerResult(root,identity,1001)).resolves.toEqual(result);
});

it("refreshes a legacy 406 once while keeping subsequent negotiated failures terminal",async()=>{
  const {healthHttpEvidence}=await import("@zoeskoul/build-executor-contracts");
  const identity=tanstackWorkerResultIdentity(actor,requestId,request);
  const failure={runtimeSmoke:{state:"failed",stage:"health",healthDiagnostic:"HEALTH_ENDPOINT_STATUS",
    healthHttp:healthHttpEvidence(406,"application/json",null)}};
  await writeTanstackWorkerResult(root,identity,failure,1000);
  const file=path.join(root,".zoebuild-worker-results-v1",requestId+".json");
  const old=JSON.parse(await fs.readFile(file,"utf8"));
  delete old.negotiated;
  await fs.writeFile(file,JSON.stringify(old));
  expect(await readTanstackWorkerResult(root,identity,1001)).toBeNull();
  await writeTanstackWorkerResult(root,identity,failure,1002);
  expect(await readTanstackWorkerResult(root,identity,1003)).toEqual(failure);
});

it("refreshes a legacy browser result under the exact actor and request without inventing a warning",async()=>{
  const identity=tanstackWorkerResultIdentity(actor,requestId,request);
  const result={runtimeSmoke:{state:"failed",stage:"browser",browserDiagnostic:"BROWSER_RESOURCE_UNAVAILABLE"}};
  await writeTanstackWorkerResult(root,identity,result,10_000);
  const file=path.join(root,".zoebuild-worker-results-v1",requestId+".json");
  const record=JSON.parse(await fs.readFile(file,"utf8"));
  expect(record.runtimePolicy).toMatch(/^[a-f0-9]{64}$/);
  delete record.runtimePolicy;
  await fs.writeFile(file,JSON.stringify(record));
  expect(await readTanstackWorkerResult(root,identity,10_001)).toBeNull();
  await expect(readTanstackWorkerResult(root,{...identity,actorSha256:"f".repeat(64)},10_001)).rejects.toThrow("identity mismatch");
  await writeTanstackWorkerResult(root,identity,result,10_002);
  expect(await readTanstackWorkerResult(root,identity,10_003)).toEqual(result);
});
