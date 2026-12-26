import {STANDALONE_RENDER_SMOKE_CHECKS,ZOEBUILD_RENDERER_LIMITS as limits} from "@zoeskoul/build-executor-contracts";
import {type StandalonePrivateApiCheck} from "./standalonePrivateApiChecks.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TanstackWorkerArtifactV1 } from "@zoeskoul/build-executor-contracts";
const m=vi.hoisted(()=>({largeAsset:vi.fn(),browserRpc:vi.fn(),api:vi.fn(),attach:vi.fn(),create:vi.fn(),start:vi.fn(),remove:vi.fn(),inspect:vi.fn(),fetch:vi.fn(),probe:vi.fn(),probeDatabase:vi.fn(),retire:vi.fn(),read:vi.fn()}));
vi.mock("../docker/dockerClient.js",()=>({docker:{createContainer:m.create}}));
vi.mock("./executeProductionBuild.js",()=>({buildProductionBuildContainerOptions:({command,immutableImageId,dependencyLease}: {command:readonly string[];immutableImageId?:string;dependencyLease?:{nodeModulesDir:string}})=>({
  Image:immutableImageId??"fixture", Cmd:[...command], Env:["RUNNER_EXEC_MODE=oneshot"], User:"1000:0", Labels:{},
  HostConfig:{Binds:["/workspaces/fixture:/workspace:rw",...(dependencyLease?[`${dependencyLease.nodeModulesDir}:/workspace/node_modules:ro`]:[])],NetworkMode:"none",Privileged:false,ReadonlyRootfs:true,CapDrop:["ALL"],SecurityOpt:["no-new-privileges:true"],Memory:1024,MemorySwap:1024,CpuQuota:100000,CpuPeriod:100000,PidsLimit:64,Tmpfs:{"/tmp":"rw,noexec,nosuid,size=256m"}},
})}));
vi.mock("./tanstackPreviewDockerTransport.js",()=>({verifyCompiledAssetHttpInsideSandbox:m.largeAsset,fetchStandaloneBrowserInsideSandbox:m.browserRpc,fetchTanstackHttpInsideSandbox:m.fetch,probeTanstackListenerInsideSandbox:m.probe,probeStandaloneDatabaseInsideSandbox:m.probeDatabase,retireTanstackHttpWorker:m.retire,verifyStandalonePrivateApiInsideSandbox:m.api}));
vi.mock("./standaloneDatabaseSandbox.js",()=>({attachStandaloneDatabaseSandbox:m.attach}));
vi.mock("./tanstackWorkerArtifact.js",()=>({readTanstackWorkerArtifact:m.read}));
import { runTanstackWorkerRuntimeSmoke, workerSmokeContainerOptions } from "./tanstackWorkerRuntimeSmoke.js";
const b64=(s:string)=>Buffer.from(s).toString("base64");
const artifact:TanstackWorkerArtifactV1={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:1,
 files:[{path:"server/server.js",encoding:"base64",data:b64("export default {fetch(){}}")},
 {path:"client/assets/app.js",encoding:"base64",data:b64("js")},{path:"client/assets/app.css",encoding:"base64",data:b64("css")}]};
const run=()=>{const onContainerCreated=vi.fn(async()=>{}),onContainerRemoved=vi.fn(async()=>{});
 return {onContainerCreated,onContainerRemoved,promise:runTanstackWorkerRuntimeSmoke({workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated,onContainerRemoved})};};
const reply=(body:string,type:string,status=200)=>({status,headers:{"content-type":type},bodyBase64:b64(body)});
afterEach(()=>vi.unstubAllEnvs());
beforeEach(()=>{
 vi.resetAllMocks();vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_API_PLAN_SHA256",undefined);m.create.mockResolvedValue({id:"container",start:m.start,remove:m.remove,inspect:m.inspect});
 m.start.mockResolvedValue(undefined);m.remove.mockResolvedValue(undefined);m.probe.mockResolvedValue(true);m.probeDatabase.mockResolvedValue(true);m.retire.mockResolvedValue(undefined);m.read.mockResolvedValue(artifact);
 m.fetch.mockImplementation(async (_id:string,request:{path:string})=>{
  switch(request.path){case "/":return reply('<html><head><link href="/assets/app.css"></head><body><script src="/assets/app.js"></script></body></html>',"text/html");
  case "/api/health":return reply('{"ok":true,"service":"generated-application"}',"application/json");
  case "/assets/app.js":return reply("js","text/javascript");case "/assets/app.css":return reply("css","text/css");default:throw new Error("unexpected request");}
 });
});
describe("U18 runtime smoke orchestration",()=>{
 it("uses a read-only workspace, no network or port bindings",()=>{
  const o=workerSmokeContainerOptions("/workspaces/fixture",artifact,"run");
  expect(o.HostConfig).toMatchObject({Binds:["/workspaces/fixture:/workspace:ro"],NetworkMode:"none",Privileged:false,ReadonlyRootfs:true,CapDrop:["ALL"]});
  expect(o.HostConfig).not.toHaveProperty("PortBindings");
 });
 it("disables local log compression for the single-file bounded log configuration",()=>{
  const o=workerSmokeContainerOptions("/workspaces/fixture",artifact,"run");
  expect(o.HostConfig.LogConfig).toEqual({Type:"local",Config:{"max-size":"1m","max-file":"1","compress":"false"}});
 });
 it("reports Docker start rejection and releases the registered container before attesting",async()=>{
  m.start.mockRejectedValue(new Error("failed to initialize logging driver"));
  const {promise,onContainerCreated,onContainerRemoved}=run();
  await expect(promise).resolves.toEqual({state:"failed",stage:"startup",artifactSha256:artifact.sha256});
  expect(onContainerCreated).toHaveBeenCalledWith("container");
  expect(onContainerCreated.mock.invocationCallOrder[0]).toBeLessThan(m.start.mock.invocationCallOrder[0]!);
  expect(m.probe).not.toHaveBeenCalled();expect(m.fetch).not.toHaveBeenCalled();
  expect(m.remove).toHaveBeenCalledWith({force:true});
  expect(m.remove.mock.invocationCallOrder[0]).toBeLessThan(m.retire.mock.invocationCallOrder[0]!);
  expect(m.retire.mock.invocationCallOrder[0]).toBeLessThan(onContainerRemoved.mock.invocationCallOrder[0]!);
  expect(onContainerRemoved.mock.invocationCallOrder[0]).toBeLessThan(m.read.mock.invocationCallOrder[0]!);
 });
 it("checks SSR, health and exact served assets then removes the container before attesting",async()=>{
  const {promise,onContainerCreated,onContainerRemoved}=run();
  await expect(promise).resolves.toEqual({state:"passed",artifactSha256:artifact.sha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2});
  expect(m.fetch.mock.calls.map(c=>c[1].path)).toEqual(["/","/api/health","/assets/app.js","/assets/app.css"]);
  expect(onContainerCreated).toHaveBeenCalledWith("container");
  expect(m.remove).toHaveBeenCalledWith({force:true});
  expect(m.remove.mock.invocationCallOrder[0]).toBeLessThan(onContainerRemoved.mock.invocationCallOrder[0]!);
  expect(m.remove.mock.invocationCallOrder[0]).toBeLessThan(m.read.mock.invocationCallOrder[0]!);
 });
 it("reports asset corruption instead of a runtime pass",async()=>{
  m.fetch.mockImplementationOnce(async()=>reply('<html><head><link href="/assets/app.css"></head><body><script src="/assets/app.js"></script></body></html>',"text/html"))
   .mockImplementationOnce(async()=>reply('{"ok":true,"service":"generated-application"}',"application/json"))
   .mockImplementationOnce(async()=>reply("wrong","text/javascript"));
  await expect(run().promise).resolves.toMatchObject({state:"failed",stage:"client-assets"});
  expect(m.remove).toHaveBeenCalledTimes(1);
 });
 it("does not attest when container removal fails",async()=>{
  m.remove.mockRejectedValue(new Error("remove failed"));const {promise,onContainerRemoved}=run();
  await expect(promise).rejects.toThrow();expect(onContainerRemoved).not.toHaveBeenCalled();expect(m.read).not.toHaveBeenCalled();
 });
 it("does not attest if artifact bytes change during execution",async()=>{
  m.read.mockResolvedValue({...artifact,sha256:"b".repeat(64)});
  await expect(run().promise).rejects.toThrow(/artifact changed/);
 });
});


it("reports only a real general-lane HTTP 500 as bounded home-route evidence",async()=>{
  m.fetch.mockResolvedValueOnce(reply("PRIVATE_RUNTIME_ERROR","text/html",500));
  const onContainerCreated=vi.fn(async()=>{}),onContainerRemoved=vi.fn(async()=>{});
  const result=await runTanstackWorkerRuntimeSmoke({workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated,onContainerRemoved,general:true});
  expect(result).toEqual({state:"failed",stage:"ssr",artifactSha256:artifact.sha256,homeStatus:500});
  expect(JSON.stringify(result)).not.toContain("PRIVATE_RUNTIME_ERROR");
  expect(m.remove).toHaveBeenCalledWith({force:true});
});
it("does not misclassify a transport failure as an HTTP application response",async()=>{
  m.fetch.mockRejectedValueOnce(Error("transport unavailable"));
  const onContainerCreated=vi.fn(async()=>{}),onContainerRemoved=vi.fn(async()=>{});
  await expect(runTanstackWorkerRuntimeSmoke({workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated,onContainerRemoved,general:true}))
    .resolves.toEqual({state:"failed",stage:"ssr",artifactSha256:artifact.sha256,ssrDiagnostic:{code:"SSR_TRANSPORT_FAILURE",stage:"unknown"}});
});


it("requires actual candidate browser evidence when the general lane requests it",async()=>{
  const onContainerCreated=vi.fn(async()=>{}),onContainerRemoved=vi.fn(async()=>{});
  const verifyBrowser=vi.fn(async()=>({kind:"verified" as const}));
  const result=await runTanstackWorkerRuntimeSmoke({workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated,onContainerRemoved,general:true,verifyBrowser});
  expect(result).toMatchObject({state:"passed",browserSmoke:"passed",artifactSha256:artifact.sha256});
  expect(verifyBrowser).toHaveBeenCalledTimes(1);
  expect(verifyBrowser).toHaveBeenCalledWith(expect.any(Function),85_000);
  expect(verifyBrowser.mock.invocationCallOrder[0]).toBeLessThan(m.remove.mock.invocationCallOrder[0]!);
});
it("distinguishes a confirmed page exception from unavailable verification",async()=>{
  const base={workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated:vi.fn(async()=>{}),onContainerRemoved:vi.fn(async()=>{}),general:true as const};
  await expect(runTanstackWorkerRuntimeSmoke({...base,verifyBrowser:async()=>({kind:"verification-rejected",code:"BROWSER_PAGE_EXCEPTION"})})).resolves.toEqual({state:"failed",stage:"browser",artifactSha256:artifact.sha256,browserDiagnostic:"BROWSER_PAGE_EXCEPTION"});
  await expect(runTanstackWorkerRuntimeSmoke({...base,verifyBrowser:async()=>({kind:"verification-rejected",code:"BROWSER_HYDRATION_MISMATCH"})})).resolves.toEqual({state:"failed",stage:"browser",artifactSha256:artifact.sha256,browserDiagnostic:"BROWSER_HYDRATION_MISMATCH"});
  await expect(runTanstackWorkerRuntimeSmoke({...base,verifyBrowser:async()=>({kind:"verification-rejected",code:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"})})).resolves.toEqual({state:"failed",stage:"browser",artifactSha256:artifact.sha256,browserDiagnostic:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"});
  await expect(runTanstackWorkerRuntimeSmoke({...base,verifyBrowser:async()=>{throw Error("unavailable")}})).resolves.toEqual({state:"failed",stage:"browser",artifactSha256:artifact.sha256,browserDiagnostic:"BROWSER_RENDERER_UNAVAILABLE"});
});


it("retains only bounded general-lane SSR response evidence",async()=>{
  const base={workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated:vi.fn(async()=>{}),onContainerRemoved:vi.fn(async()=>{}),general:true as const};
  for(const [response,expected] of [
    [reply("PRIVATE_PAYLOAD","text/html",503),{code:"SSR_HTTP_STATUS",status:503}],
    [reply("PRIVATE_PAYLOAD","application/json"),{code:"SSR_CONTENT_TYPE"}],
    [reply("<html><body>PRIVATE_PAYLOAD</body></html>","text/html"),{code:"SSR_DOCUMENT_INCOMPLETE"}],
  ] as const){
    m.fetch.mockResolvedValueOnce(response);
    const result=await runTanstackWorkerRuntimeSmoke(base);
    expect(result).toEqual({state:"failed",stage:"ssr",artifactSha256:artifact.sha256,ssrDiagnostic:expected});
    expect(JSON.stringify(result)).not.toContain("PRIVATE_PAYLOAD");
  }
  const error=Object.assign(Error("PRIVATE_PAYLOAD"),{name:"TanstackPreviewTransportError",stage:"deadline"});
  m.fetch.mockRejectedValueOnce(error);
  await expect(runTanstackWorkerRuntimeSmoke(base)).resolves.toMatchObject({state:"failed",stage:"ssr",ssrDiagnostic:{code:"SSR_TRANSPORT_FAILURE",stage:"deadline"}});
});

it("binds functional success and failure to the exact plan and refuses a smoke-only result",async()=>{
  const browserChecks=[{op:"assert-text",text:"Ready"}] as const;
  const base={workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated:vi.fn(async()=>{}),onContainerRemoved:vi.fn(async()=>{}),general:true as const,browserChecks};
  await expect(runTanstackWorkerRuntimeSmoke({...base,verifyBrowser:async()=>({kind:"verified",functionalSteps:1})})).resolves.toMatchObject({state:"passed",functionalVerification:{stepsPassed:1,planSha256:expect.stringMatching(/^[a-f0-9]{64}$/)}});
  await expect(runTanstackWorkerRuntimeSmoke({...base,verifyBrowser:async()=>({kind:"verified"})})).resolves.toEqual({state:"failed",stage:"browser",artifactSha256:artifact.sha256,browserDiagnostic:"BROWSER_RENDERER_UNAVAILABLE"});
  await expect(runTanstackWorkerRuntimeSmoke({...base,verifyBrowser:async()=>({kind:"verification-rejected",code:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalStep:0})})).resolves.toMatchObject({state:"failed",stage:"browser",browserDiagnostic:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalVerification:{failedStep:0,planSha256:expect.stringMatching(/^[a-f0-9]{64}$/)}});
});


it("keeps the dependency mount readonly and image pinned through runtime smoke",async()=>{
  const lease={nodeModulesDir:`/workspaces/.zoebuild-preview-dependency-layers-v1/${"a".repeat(64)}/node_modules`,release:vi.fn()};
  const immutableImageId=`sha256:${"b".repeat(64)}`;
  await expect(runTanstackWorkerRuntimeSmoke({workspaceDir:"/workspaces/fixture",artifact,runId:"run",
    onContainerCreated:vi.fn(async()=>{}),onContainerRemoved:vi.fn(async()=>{}),
    dependencies:{immutableImageId,dependencyLease:lease}})).resolves.toMatchObject({state:"passed"});
  expect(m.create).toHaveBeenCalledWith(expect.objectContaining({Image:immutableImageId,
    HostConfig:expect.objectContaining({Binds:["/workspaces/fixture:/workspace:ro",`${lease.nodeModulesDir}:/workspace/node_modules:ro`],NetworkMode:"none"})}));
  expect(lease.release).not.toHaveBeenCalled(); // caller owns the lease through all stages
});

describe("Private database runtime smoke",()=>{
 const scope={ownerKey:`u:${"a".repeat(64)}`,projectId:"pilot-project",sourceVersion:2,environment:"verification" as const,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"b".repeat(64)};
 function databaseRun(){
  const close=vi.fn(async()=>{}),isOpen=vi.fn(()=>true),binding={close,isOpen},open=vi.fn(async()=>binding);
  m.attach.mockImplementation(async options=>({...options,Env:[...options.Env,"DATABASE_URL=fixture"],HostConfig:{...options.HostConfig,Mounts:[{Type:"bind",Target:"/run/zoe-app-db",ReadOnly:true}]}}));
  m.browserRpc.mockResolvedValue({status:200,headers:{"content-type":"application/json"},bodyBase64:b64("{}"),setCookies:[]});
  const input={workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated:vi.fn(async()=>{}),onContainerRemoved:vi.fn(async()=>{}),general:true as const,
   dependencies:{immutableImageId:`sha256:${"a".repeat(64)}`},browserChecks:[{op:"click" as const,role:"button" as const,name:"Save"},{op:"assert-text" as const,text:"fixture"}],verifyBrowser:vi.fn(async(_get:unknown,_window:unknown,statefulGet?:Parameters<NonNullable<Parameters<typeof runTanstackWorkerRuntimeSmoke>[0]["verifyBrowser"]>>[2])=>{if(!statefulGet)throw Error("missing private relay");await statefulGet({kind:"browser-request",path:"_serverFn/"+"a".repeat(64),method:"POST",accept:"application/json",contentType:"application/json",cookie:"",bodyBase64:b64("{}")});return {kind:"verified" as const,functionalSteps:2};}),databaseRuntime:{scope,openRuntimeBinding:open}};
  return {input,open,close,isOpen,binding};
 }
 it("selects the publication probe only for the trusted publication runtime",async()=>{
  const {PUBLICATION_DATABASE_PROBE_WORKER_MS}=await import("./publicationRuntimeAuthorityBudget.js");
  const f=databaseRun();
  m.probeDatabase.mockResolvedValueOnce(false);
  await expect(runTanstackWorkerRuntimeSmoke({...f.input,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS,
    databaseRuntime:{...f.input.databaseRuntime,publicationRuntime:true}})).resolves.toMatchObject({state:"failed",stage:"health"});
  expect(m.probeDatabase).toHaveBeenCalledWith("container",PUBLICATION_DATABASE_PROBE_WORKER_MS,true);
  expect(f.close).toHaveBeenCalledOnce();
 });
 it("requires browser verification before opening a relay",async()=>{
  const f=databaseRun();await expect(runTanstackWorkerRuntimeSmoke({...f.input,verifyBrowser:undefined})).resolves.toMatchObject({state:"failed",stage:"configuration"});expect(f.open).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();
 });
 it("binds runtime only, disables candidate logs, and closes before artifact attestation",async()=>{
  const f=databaseRun();await expect(runTanstackWorkerRuntimeSmoke(f.input)).resolves.toMatchObject({state:"passed",browserSmoke:"passed",functionalVerification:{stepsPassed:2}});
  expect(m.attach).toHaveBeenCalledWith(expect.objectContaining({HostConfig:expect.objectContaining({NetworkMode:"none",LogConfig:{Type:"none",Config:{}}})}),f.binding,"runtime",scope);
  expect(f.close).toHaveBeenCalledOnce();expect(f.close.mock.invocationCallOrder[0]).toBeLessThan(m.read.mock.invocationCallOrder[0]!);
 });
 it("classifies early private startup failures without exposing errors or starting the application",async()=>{
  for(const reason of ["runtime-binding-failed","runtime-attach-failed","runtime-container-create-failed"] as const){
   const f=databaseRun(),log=vi.spyOn(console,"info").mockImplementation(()=>{});
   const step=reason==="runtime-binding-failed"?f.open:reason==="runtime-attach-failed"?m.attach:m.create;
   step.mockRejectedValueOnce(Error("private connection details"));
   try{
    await expect(runTanstackWorkerRuntimeSmoke(f.input)).resolves.toMatchObject({state:"failed",stage:"startup"});
    expect(log).toHaveBeenCalledWith("[ZOE-DB-RUNTIME-OUTCOME]",{runId:"run",attemptId:scope.attemptId,outcome:"failed",stage:"startup",reason});
    expect(log).toHaveBeenCalledWith("[ZOE-WORKER-SMOKE-STAGE]",{runId:"run",stage:"startup",elapsedMs:expect.any(Number)});
    expect(JSON.stringify(log.mock.calls)).not.toContain("private connection details");
    expect(m.start).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledTimes(reason==="runtime-binding-failed"?0:1);
   }finally{log.mockRestore();}
  }
 });
 it("revokes transport even on create failure or unconfirmed teardown",async()=>{
  let f=databaseRun();m.create.mockRejectedValueOnce(Error("create failed"));await expect(runTanstackWorkerRuntimeSmoke(f.input)).resolves.toMatchObject({state:"failed"});expect(f.close).toHaveBeenCalledOnce();
  f=databaseRun();m.remove.mockRejectedValueOnce(Error("remove failed"));await expect(runTanstackWorkerRuntimeSmoke(f.input)).rejects.toThrow();expect(f.close).toHaveBeenCalledOnce();expect(f.input.onContainerRemoved).not.toHaveBeenCalled();
 });
 it("rejects obsolete API plans before opening a database relay even with stale environment pins",async()=>{
  const f=databaseRun();const apiChecks:StandalonePrivateApiCheck[]=[{method:"POST",path:"/api/login",session:"a",status:200,expectJson:{keys:["ok"],value:true}}];
  vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_API_PLAN_SHA256","a".repeat(64));
  await expect(runTanstackWorkerRuntimeSmoke({...f.input,databaseRuntime:{...f.input.databaseRuntime,apiChecks}})).resolves.toMatchObject({state:"failed",stage:"configuration"});
  expect(f.open).not.toHaveBeenCalled();expect(m.api).not.toHaveBeenCalled();
 });
 it("requires a real successful scoped browser POST and real SSR readiness without a REST health route",async()=>{
  const f=databaseRun();
  vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_STATEFUL_BROWSER_SCOPE","obsolete-unrelated-identity");
  const browserChecks=[{op:"click" as const,role:"button" as const,name:"Save"},{op:"assert-text" as const,text:"fixture"}];
  const input={...f.input,browserChecks};
  await expect(runTanstackWorkerRuntimeSmoke({...input,verifyBrowser:async()=>({kind:"verified",functionalSteps:2})})).resolves.toMatchObject({state:"failed",stage:"browser"});
  m.browserRpc.mockResolvedValue({status:200,headers:{"content-type":"application/json"},bodyBase64:b64("{}"),setCookies:[]});
  await expect(runTanstackWorkerRuntimeSmoke({...input,verifyBrowser:async(_get,_window,statefulGet)=>{
   if(!statefulGet)throw Error("missing scoped relay");
   await statefulGet({kind:"browser-request",path:"_serverFn/"+"a".repeat(64),method:"POST",accept:"application/json",contentType:"application/json",cookie:"",bodyBase64:b64("{}")});
   return {kind:"verified",functionalSteps:2};
  }})).resolves.toMatchObject({state:"passed",functionalVerification:{stepsPassed:2}});
  expect(m.fetch.mock.calls.map(c=>c[1].path)).not.toContain("/api/health");expect(m.api).not.toHaveBeenCalled();expect(m.browserRpc).toHaveBeenCalledOnce();
 });
 it("checks real rendering and database reachability without a functional mutation",async()=>{
  const f=databaseRun(),input={...f.input,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS};
  const result=await runTanstackWorkerRuntimeSmoke({...input,verifyBrowser:async()=>({kind:"verified",functionalSteps:2})});
  expect(result).toMatchObject({state:"passed",browserSmoke:"passed",standaloneRenderSmoke:true});
  expect(result).not.toHaveProperty("functionalVerification");expect(m.browserRpc).not.toHaveBeenCalled();
  expect(m.probeDatabase).toHaveBeenCalledOnce();expect(f.close).toHaveBeenCalledOnce();
  const blocked=databaseRun();
  await expect(runTanstackWorkerRuntimeSmoke({...blocked.input,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS})).resolves.toMatchObject({state:"failed",stage:"browser"});
  expect(m.browserRpc).not.toHaveBeenCalled();
  const lost=databaseRun();m.probeDatabase.mockResolvedValueOnce(false);
  await expect(runTanstackWorkerRuntimeSmoke({...lost.input,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS,verifyBrowser:async()=>({kind:"verified",functionalSteps:2})})).resolves.toMatchObject({state:"failed",stage:"health"});
 });
 it("cannot return passed evidence from a revoked runtime lease",async()=>{
  const f=databaseRun();f.isOpen.mockReturnValue(false);await expect(runTanstackWorkerRuntimeSmoke(f.input)).resolves.toMatchObject({state:"failed"});expect(f.close).toHaveBeenCalledOnce();
 });
 it("logs explicit browser rejection with the bounded failed step and never starts API",async()=>{
  const f=databaseRun();const log=vi.spyOn(console,"info").mockImplementation(()=>{});
  try{
   const result=await runTanstackWorkerRuntimeSmoke({...f.input,verifyBrowser:async()=>({kind:"verification-rejected",code:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalStep:0})});
   expect(result).toMatchObject({state:"failed",stage:"browser",browserDiagnostic:"BROWSER_FUNCTIONAL_STEP_FAILED"});
   expect(log).toHaveBeenCalledWith("[ZOE-DB-RUNTIME-OUTCOME]",{runId:"run",attemptId:scope.attemptId,outcome:"failed",stage:"browser",reason:"browser-rejected",browserDiagnostic:"BROWSER_FUNCTIONAL_STEP_FAILED",failedStep:0});
   expect(m.api).not.toHaveBeenCalled();
  }finally{log.mockRestore();}
 });
 it("distinguishes a passed browser followed by a revoked runtime lease",async()=>{
  const f=databaseRun();f.isOpen.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);const log=vi.spyOn(console,"info").mockImplementation(()=>{});
  try{
   await expect(runTanstackWorkerRuntimeSmoke(f.input)).resolves.toMatchObject({state:"failed"});
   expect(log).toHaveBeenCalledWith("[ZOE-DB-RUNTIME-OUTCOME]",{runId:"run",attemptId:scope.attemptId,outcome:"browser-passed",stage:"browser",browserSteps:2});
   expect(log).toHaveBeenCalledWith("[ZOE-DB-RUNTIME-OUTCOME]",{runId:"run",attemptId:scope.attemptId,outcome:"failed",stage:"browser",reason:"runtime-lease-revoked"});
   expect(m.api).not.toHaveBeenCalled();
  }finally{log.mockRestore();}
 });
 it("does not start browser verification when the exact private database is unreachable",async()=>{
  const f=databaseRun();m.probeDatabase.mockResolvedValueOnce(false);
  await expect(runTanstackWorkerRuntimeSmoke(f.input)).resolves.toMatchObject({state:"failed",stage:"health"});
  expect(f.input.verifyBrowser).not.toHaveBeenCalled();
  expect(f.close).toHaveBeenCalledOnce();
 });
 it("does not log arbitrary browser exception text",async()=>{
  const f=databaseRun();const log=vi.spyOn(console,"info").mockImplementation(()=>{});
  try{
   await expect(runTanstackWorkerRuntimeSmoke({...f.input,verifyBrowser:async()=>{throw Error("PRIVATE_PAYLOAD");}})).resolves.toMatchObject({state:"failed"});
   expect(log).toHaveBeenCalledWith("[ZOE-DB-RUNTIME-OUTCOME]",{runId:"run",attemptId:scope.attemptId,outcome:"failed",stage:"browser",reason:"browser-unavailable",browserDiagnostic:"BROWSER_RENDERER_UNAVAILABLE"});
   expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE_PAYLOAD");
  }finally{log.mockRestore();}
 });
});

it.each([
 ...([301,302,307,308,401,403] as const).map(status=>[status,"text/html","secret","HEALTH_ENDPOINT_STATUS"] as const),
 [404,"text/html","private not found","HEALTH_ENDPOINT_NOT_FOUND"],
 [500,"text/html","private exception","HEALTH_ENDPOINT_SERVER_ERROR"],
 [200,"text/html","private html","HEALTH_ENDPOINT_CONTENT_TYPE"],
 [200,"application/json","invalid private json","HEALTH_ENDPOINT_PAYLOAD_INVALID"],
 [200,"application/json",'{"ok":false,"service":"private"}',"HEALTH_ENDPOINT_PAYLOAD_INVALID"],
] as const)("distinguishes actual health status %s and payload failures without leaking bodies",async(status,mime,body,healthDiagnostic)=>{
  m.fetch.mockImplementationOnce(async()=>reply('<html><head><link href="/assets/app.css"></head><body><script src="/assets/app.js"></script></body></html>',"text/html"))
    .mockResolvedValueOnce(reply(body,mime,status));
  await expect(run().promise).resolves.toEqual({state:"failed",stage:"health",artifactSha256:artifact.sha256,healthDiagnostic,
    healthHttp:{status,route:"/api/health",method:"GET",ssrPassed:true,applicationReached:true,handler:"unconfirmed",contentType:mime,redirect:status>=300&&status<400?"unknown":"none"}});
  expect(m.remove).toHaveBeenCalledOnce();
});
it.each([["queue_capacity","HEALTH_TRANSPORT_BUSY"],["docker_exec_attach","HEALTH_TRANSPORT_DOCKER_UNAVAILABLE"],["deadline","HEALTH_TRANSPORT_UNCONFIRMED"]] as const)("retains a closed health transport diagnostic (%s)",async(stage,healthDiagnostic)=>{
  m.fetch.mockImplementationOnce(async()=>reply('<html><head><link href="/assets/app.css"></head><body><script src="/assets/app.js"></script></body></html>',"text/html"))
    .mockRejectedValueOnce(Object.assign(Error("private transport text"),{name:"TanstackPreviewTransportError",stage}));
  await expect(run().promise).resolves.toEqual({state:"failed",stage:"health",artifactSha256:artifact.sha256,healthDiagnostic});
  expect(m.remove).toHaveBeenCalledOnce();
});

// A valid asset above the buffered HTTP limit must still be verified through
// the exact disposable runtime, never replayed without HTTP identity evidence.
it.each([false,true])("uses bounded HTTP identity evidence for large client assets (reject=%s)",async(reject)=>{
 const data=Buffer.alloc(limits.responseBodyBytes+1,97).toString("base64");
 const large={...artifact,files:artifact.files.map(f=>f.path==="client/assets/app.js"?{...f,data}:f)};
 m.read.mockResolvedValue(large);
 if(reject)m.largeAsset.mockRejectedValue(Error("fixture mismatch"));
 else m.largeAsset.mockResolvedValue({status:200,headers:{"content-type":"text/javascript"},bodyBase64:data});
 const result=await runTanstackWorkerRuntimeSmoke({workspaceDir:"/workspaces/fixture",artifact:large,runId:"run",onContainerCreated:async()=>{},onContainerRemoved:async()=>{}});
 expect(m.largeAsset).toHaveBeenCalledWith("container","/assets/app.js","*/*",data);
 expect(m.fetch.mock.calls.some(call=>call[1]?.path==="/assets/app.js")).toBe(false);
 expect(result.state).toBe(reject?"failed":"passed");
});

it("separates private process and listener readiness from an application 406",async()=>{
 const log=vi.spyOn(console,"info").mockImplementation(()=>{});
 try{
   m.fetch.mockResolvedValueOnce(reply("<html><head></head><body>Home</body></html>","text/html"))
     .mockResolvedValueOnce(reply('{"ok":true,"service":"generated-application"}',"application/json",406));
   await expect(run().promise).resolves.toMatchObject({state:"failed",stage:"health",healthHttp:{status:406,redirect:"none"}});
   expect(m.fetch.mock.calls[1]![1]).toMatchObject({method:"GET",path:"/api/health",headers:{accept:"application/json, text/html;q=0.1"}});
   expect(log).toHaveBeenCalledWith("[ZOE-WORKER-READINESS]",expect.objectContaining({
    processStarted:true,listenerReady:true,httpReached:true,ssrPassed:true,applicationHealthPassed:false,clientAssetsPassed:false}));
 }finally{log.mockRestore();}
});

describe("source quality evidence",()=>{
 const smoke=(verifyBrowser:Parameters<typeof runTanstackWorkerRuntimeSmoke>[0]["verifyBrowser"])=>runTanstackWorkerRuntimeSmoke({
   workspaceDir:"/workspaces/fixture",artifact,runId:"run",onContainerCreated:async()=>{},onContainerRemoved:async()=>{},general:true,verifyBrowser});
 const page=(additional="")=>m.fetch.mockImplementationOnce(async()=>reply(
   '<html><head><link href="/assets/app.css"></head><body><script src="/assets/app.js"></script><img src="/media/older.jpg?q=">'+additional+'</body></html>',"text/html"));
 it("attempts isolated rendering despite historical SSR omissions and retains all eager failures",async()=>{
   page('<video preload="auto" src="/media/movie.mp4"></video><audio preload="auto" src="/media/song.mp3"></audio>');
   const renderer=vi.fn(async()=>({kind:"verified" as const}));
   const result=await smoke(renderer);
   expect(renderer).toHaveBeenCalledOnce();
   expect(result).toMatchObject({state:"failed",stage:"browser",browserDiagnostic:"BROWSER_RESOURCE_UNAVAILABLE",
     browserQuality:{homeStatus:200,healthStatus:200,verifiedClientAssets:2,complete:false,
       missing:expect.arrayContaining(["older.jpg","movie.mp4","song.mp3"].map(name=>expect.objectContaining({path:"/media/"+name,artifactMember:false})))}});
 });
 it("requires every declared entry chunk even with a working first script",async()=>{
   page('<script src="/assets/absent.js"></script>');
   const renderer=vi.fn(async()=>({kind:"verified" as const}));
   expect(await smoke(renderer)).toMatchObject({state:"failed",stage:"client-assets"});
   expect(renderer).not.toHaveBeenCalled();
 });
 it.each(["BROWSER_POLICY_ENDPOINT","BROWSER_POLICY_METHOD","BROWSER_EXTERNAL_RESOURCE_BLOCKED","BROWSER_PAGE_EXCEPTION","BROWSER_RELAY_FAILURE","BROWSER_RENDERER_UNAVAILABLE","BROWSER_RESOURCE_UNAVAILABLE"] as const)("does not mask %s with an earlier missing image",async code=>{
   page();
   const result=await smoke(async()=>({kind:"verification-rejected",code}));
   expect(result).toMatchObject({state:"failed",browserDiagnostic:code});
   expect(result).not.toHaveProperty("browserQuality");
 });
 it("distinguishes bounded renderer capacity from an unexplained exception",async()=>{
   expect(await smoke(async()=>({kind:"verification-rejected",code:"BROWSER_RENDERER_UNAVAILABLE",temporaryHostFailure:"engine-503"})))
     .toMatchObject({state:"failed",browserQuality:{temporaryHostFailure:"engine-503",complete:false,missing:[]}});
   expect(await smoke(async()=>({kind:"verification-rejected",code:"BROWSER_RENDERER_BUSY"}))).toMatchObject({state:"failed",browserQuality:{complete:false,missing:[]}});
   expect(await smoke(async()=>{throw Error();})).not.toHaveProperty("browserQuality");
 });
});
