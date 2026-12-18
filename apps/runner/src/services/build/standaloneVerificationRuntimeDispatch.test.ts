import {STANDALONE_RENDER_SMOKE_CHECKS,STANDALONE_SKIPPED_READBACK_SHA256,standaloneRenderSmokeEvidence} from "@zoeskoul/build-executor-contracts";
import {TrustedProductionBuildStepFailure} from "./productionBuildStepFailure.js";
import {StandaloneRuntimeBrowserRejection,StandaloneRuntimeRelayFailure} from "./standaloneRuntimeBrowserRejection.js";
import {describe,it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import type {TanstackWorkerBuildExecutionResponseV1,ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
vi.mock("./tanstackWorkerBuild.js",()=>({executeTanstackWorkerVerificationMigration:vi.fn(),executeTanstackWorkerVerificationRuntime:vi.fn()}));
import {dispatchScopedVerificationRuntime} from "./standaloneVerificationRuntimeDispatch.js";
import {authorizeDependencyExport} from "./runtimeDependencyExport.js";
import {env as runnerEnv} from "../../lib/env.js";
import {workerVerificationSnapshot} from "./tanstackWorkerRuntimePolicy.js";
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project-1",sourceVersion:2,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"prisma/schema.prisma",content:"fixture"}],browserChecks:[{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Inventory"}]};
const scope={ownerKey:"u:"+"a".repeat(64),projectId:request.buildProjectId,sourceVersion:2,environment:"verification" as const,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:workerVerificationSnapshot(request)};
const runner={workspaceRoot:"/private/workspaces",filesystemPolicy:"shared-group-v1",sandboxUser:"1000:0"};
const browserSha256=createHash("sha256").update(JSON.stringify(request.browserChecks)).digest("hex");
const env={RUNNER_EXECUTION_POOL:"zoebuild"};
const receipt={state:"database-runtime-browser-verified-unpromoted" as const,projectId:scope.projectId,sourceVersion:2,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,artifactSha256:"c".repeat(64),functionalVerification:{planSha256:browserSha256,stepsPassed:2}};
function fixture(){return {env:{...env},authorize:vi.fn(),execute:vi.fn(async()=>receipt),authority:vi.fn(async():Promise<unknown>=>({ok:true,readback:{readbackSha256:"d".repeat(64),checksPassed:1}}))};}
describe("Private runtime dispatch",()=>{
 it("requires state-changing browser checks and exact candidate identity before dispatch",async()=>{const f=fixture();await expect(dispatchScopedVerificationRuntime({...request,browserChecks:[{op:"assert-text",text:"Inventory"}]},scope,runner,f)).rejects.toThrow();await expect(dispatchScopedVerificationRuntime({...request,sourceVersion:3},scope,runner,f)).rejects.toThrow();await expect(dispatchScopedVerificationRuntime(request,scope,runner,{...f,env:{RUNNER_EXECUTION_POOL:"zoeskoul-learning"}})).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();});
 it("returns only private evidence after authority readback",async()=>{const f=fixture();const result=await dispatchScopedVerificationRuntime(request,scope,runner,f);expect(result.state).toBe("database-runtime-readback-verified-unpromoted");expect(result.privateApiVerification).toBeNull();expect(f.authority).toHaveBeenCalledWith(scope.ownerKey,expect.objectContaining({action:"runtime-complete",evidence:{artifactSha256:receipt.artifactSha256,browserSha256,browserSteps:2,apiSha256:null,apiSteps:0}}));expect(f.execute).toHaveBeenCalledOnce();});
 it("rejects mismatched evidence and readback refusal without retry",async()=>{const f=fixture();f.execute.mockResolvedValueOnce({...receipt,artifactSha256:"bad"});await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();expect(f.authority).not.toHaveBeenCalled();f.authority.mockResolvedValueOnce({ok:false});await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();expect(f.execute).toHaveBeenCalledTimes(2);expect(f.authority).toHaveBeenCalledOnce();});
});

it("retains only exact browser rejection after worker cleanup, never a success receipt",async()=>{
 const f=fixture(),rejection={artifactSha256:receipt.artifactSha256,browserSha256,failedStep:0};
 f.execute.mockRejectedValueOnce(new StandaloneRuntimeBrowserRejection(rejection));
 await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();
 expect(f.authority).toHaveBeenCalledWith(scope.ownerKey,expect.objectContaining({action:"runtime-reject",rejection}));
 f.authority.mockClear();f.execute.mockRejectedValueOnce(new StandaloneRuntimeBrowserRejection({...rejection,failedStep:2}));
 await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();expect(f.authority).not.toHaveBeenCalled();
 f.execute.mockRejectedValueOnce(Error("cleanup failed"));await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();expect(f.authority).not.toHaveBeenCalled();
});

it("rejects fabricated private API evidence and mismatched browser evidence",async()=>{
 const f=fixture();
 // The runner must reject unexpected private API evidence, even if the worker claims success.
 const execute=vi.fn(async()=>({...receipt,privateApiVerification:{planSha256:"e".repeat(64),stepsPassed:1}}));
 await expect(dispatchScopedVerificationRuntime(request,scope,runner,{...f,execute})).rejects.toThrow();
 f.execute.mockResolvedValueOnce({...receipt,functionalVerification:{planSha256:"f".repeat(64),stepsPassed:2}});
 await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();
 expect(f.authority).not.toHaveBeenCalled();
});

it("preserves authenticated compiler failure without claiming runtime authority",async()=>{
 const f=fixture(),failure=new TrustedProductionBuildStepFailure("build","nonzero-exit");
 f.execute.mockRejectedValueOnce(failure);
 await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toBe(failure);
 expect(f.authority).not.toHaveBeenCalled();expect(f.execute).toHaveBeenCalledOnce();
});

it("records a cleaned relay failure without success or functional rejection",async()=>{const f=fixture(),failure={artifactSha256:receipt.artifactSha256,browserSha256,code:"BROWSER_RELAY_FAILURE" as const};f.execute.mockRejectedValueOnce(new StandaloneRuntimeRelayFailure(failure));await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();expect(f.authority).toHaveBeenCalledWith(scope.ownerKey,expect.objectContaining({action:"runtime-relay-failure",failure}));expect(f.authority).toHaveBeenCalledOnce();expect(f.execute).toHaveBeenCalledOnce();});
it("does not acknowledge an incorrect relay failure plan or unknown cleanup outcome",async()=>{const f=fixture();f.execute.mockRejectedValueOnce(new StandaloneRuntimeRelayFailure({artifactSha256:receipt.artifactSha256,browserSha256:"f".repeat(64),code:"BROWSER_RELAY_FAILURE"}));await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();f.execute.mockRejectedValueOnce(Error("cleanup failed"));await expect(dispatchScopedVerificationRuntime(request,scope,runner,f)).rejects.toThrow();expect(f.authority).not.toHaveBeenCalled();});

it("returns a distinct smoke-only receipt and rejects cross-mode evidence or fake business success",async()=>{
 const smokeRequest={...request,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS};
 const smokeReceipt={...receipt,state:"database-runtime-smoke-verified-unpromoted" as const,functionalVerification:null,smokeEvidence:standaloneRenderSmokeEvidence()};
 const f=fixture(),execute=vi.fn(async()=>smokeReceipt);
 const ack={ok:true,readback:{readbackSha256:STANDALONE_SKIPPED_READBACK_SHA256,checksPassed:0,state:"skipped"}};
 f.authority.mockResolvedValue(ack);
 await expect(dispatchScopedVerificationRuntime(smokeRequest,scope,runner,{...f,execute})).resolves.toMatchObject({state:"database-runtime-smoke-verified-unpromoted",functionalVerification:null,readback:ack.readback});
 expect(f.authority).toHaveBeenCalledWith(scope.ownerKey,expect.objectContaining({action:"runtime-complete",evidence:expect.objectContaining({verificationMode:"render-smoke-v1",browserSteps:0,apiSteps:0})}));
 f.authority.mockClear();
 await expect(dispatchScopedVerificationRuntime(request,scope,runner,{...f,execute})).rejects.toThrow();
 await expect(dispatchScopedVerificationRuntime(smokeRequest,scope,runner,f)).rejects.toThrow();
 expect(f.authority).not.toHaveBeenCalled();
 f.authority.mockResolvedValueOnce({ok:true,readback:{...ack.readback,checksPassed:1}});
 await expect(dispatchScopedVerificationRuntime(smokeRequest,scope,runner,{...f,execute})).rejects.toThrow();
});

it("exports a publication artifact and exact dependency ticket only after matching independent readback",async()=>{
 const smokeRequest={...request,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS};
 const smokeReceipt={...receipt,state:"database-runtime-smoke-verified-unpromoted" as const,functionalVerification:null,smokeEvidence:standaloneRenderSmokeEvidence()};
 const build:TanstackWorkerBuildExecutionResponseV1["result"]={protocolVersion:1,operation:"production-build",buildProjectId:scope.projectId,sourceVersion:2,snapshotSha256:scope.snapshotSha256,artifact:{type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:receipt.artifactSha256,totalBytes:1,files:[{path:"server/server.js",encoding:"base64",data:"YQ=="}]},runtimeDependencies:{format:"zoebuild-dependency-tree-v1",artifactSha256:receipt.artifactSha256,snapshotSha256:scope.snapshotSha256,runtimeImageId:"sha256:"+"a".repeat(64),layerKey:"b".repeat(64),lockSha256:"c".repeat(64),packageSha256:"d".repeat(64),treeSha256:"e".repeat(64),treeBytes:1,treeEntries:1},runtimeSmoke:{state:"passed",artifactSha256:receipt.artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"}};
 const f=fixture(),executePublication=vi.fn(async()=>({receipt:smokeReceipt,build}));
 const ack={ok:true,readback:{readbackSha256:STANDALONE_SKIPPED_READBACK_SHA256,checksPassed:0,state:"skipped"},publicationExport:{operationId:scope.attemptId,snapshotSha256:scope.snapshotSha256,artifactSha256:receipt.artifactSha256}};
 const options={...f,publication:true as const,executePublication};
 for(const denial of [{...ack,publicationExport:undefined},{...ack,publicationExport:{...ack.publicationExport,operationId:"other"}},{...ack,publicationExport:{...ack.publicationExport,artifactSha256:"f".repeat(64)}},{...ack,readback:{...ack.readback,checksPassed:1}}]){
  f.authority.mockResolvedValueOnce(denial);await expect(dispatchScopedVerificationRuntime(smokeRequest,scope,runner,options)).rejects.toThrow();
 }
 f.authority.mockResolvedValue(ack);
 const result=await dispatchScopedVerificationRuntime(smokeRequest,scope,runner,options);
 if(!("publicationBuild" in result))throw Error("missing publication build");
 const published=result.publicationBuild;
 if(!published||typeof published!=="object"||!("artifact" in published)||!("dependencyExportTicket" in published))throw Error("invalid publication build");
 expect(published.artifact).toEqual(build.artifact);
 expect(authorizeDependencyExport(scope.ownerKey,{scope:{buildProjectId:scope.projectId,sourceVersion:2,receipt:build.runtimeDependencies},ticket:published.dependencyExportTicket},runnerEnv.runnerSharedSecret)).toEqual({buildProjectId:scope.projectId,sourceVersion:2,receipt:build.runtimeDependencies});
 executePublication.mockResolvedValueOnce({receipt:smokeReceipt,build:{...build,runtimeDependencies:{...build.runtimeDependencies!,artifactSha256:"f".repeat(64)}}});
 await expect(dispatchScopedVerificationRuntime(smokeRequest,scope,runner,options)).rejects.toThrow();
 expect(f.execute).not.toHaveBeenCalled();
 // An ordinary editor smoke must never export even with a publication-shaped ACK.
 const normal=await dispatchScopedVerificationRuntime(smokeRequest,scope,runner,{...f,execute:vi.fn(async()=>smokeReceipt)});
 expect("publicationBuild" in normal).toBe(false);
});
