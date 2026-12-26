import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {STANDALONE_RENDER_SMOKE_CHECKS,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {PROJECT_DEPENDENCY_APPROVAL_PATH} from "@zoeskoul/build-preparation";
import {TrustedProductionBuildStepFailure} from "./productionBuildStepFailure.js";
const mock=vi.hoisted(()=>({workspace:vi.fn(async()=>"/fixture/workspace"),mountpoints:vi.fn(async(_root:string,_dirs:string[])=>{}),permissions:vi.fn(async()=>{}),cleanup:vi.fn(async()=>{}),build:vi.fn(async(_args:{command:readonly string[]})=>{}),prisma:vi.fn(async()=>{}),authorize:vi.fn(),release:vi.fn(),write:vi.fn(async()=>{}),clear:vi.fn(async()=>{}),artifact:vi.fn(),smoke:vi.fn(),migration:vi.fn(),layerIdentity:undefined as string|undefined,collect:vi.fn(),remember:vi.fn(),take:vi.fn(),restore:vi.fn(),key:vi.fn(()=>"compiled-key")}));
vi.mock("../workspace/workspacePolicy.js",()=>({reserveWorkspaceRootCapacity:async()=>()=>{}}));
vi.mock("../workspace/createWorkspace.js",()=>({createWorkspace:mock.workspace,ensureWorkspaceRuntimeFiles:mock.mountpoints}));
vi.mock("../workspace/cleanupWorkspace.js",()=>({cleanupWorkspaceNow:mock.cleanup}));
vi.mock("../workspace/workspacePermissions.js",()=>({ensureWorkspaceWritableForShellUser:mock.permissions}));
vi.mock("./executeProductionBuild.js",()=>({executeBuildStep:mock.build}));
vi.mock("./standalonePrismaClientGeneration.js",()=>({STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND:["node"],standalonePrismaClientCommands:()=>[["node"]],runStandalonePrismaClientGeneration:mock.prisma}));
vi.mock("./standaloneVerificationMigration.js",()=>({runStandaloneVerificationMigration:mock.migration}));
vi.mock("./trustedBuildOperations.js",()=>({trustedPrismaNativeToolCommand:()=>null}));
vi.mock("./registeredStarterDependencyLayer.js",()=>({registeredStarterDependencyLayer:async()=>null}));
vi.mock("./standaloneDatabaseSandbox.js",()=>({isStandaloneVerificationExecutionScope:()=>true}));
vi.mock("./tanstackWorkerArtifact.js",()=>({readTanstackWorkerArtifact:mock.artifact}));
vi.mock("./tanstackWorkerRuntimeSmoke.js",()=>({runTanstackWorkerRuntimeSmoke:mock.smoke}));
vi.mock("./tanstackWorkerBuildPolicy.js",()=>({assertTanstackWorkerBuildRequest:()=>{}}));
vi.mock("./tanstackPreviewSourceAuthorization.js",()=>({authorizeTanstackBuildDependencies:mock.authorize}));
vi.mock("./tanstackPreviewIdentity.js",()=>({resolveTanstackPreviewIdentity:async()=>({runtimeImageId:"sha256:"+"a".repeat(64)})}));
vi.mock("./tanstackPreviewDockerDriver.js",()=>({tanstackPreviewDependencyKey:()=>"fixture",prepareTanstackPreviewDependencies:async()=>({mode:"hit",lease:{release:mock.release,verifiedLayerIdentity:mock.layerIdentity}})}));
vi.mock("./previewDependencyLayerStore.js",()=>({previewDependencyLayerStore:{}}));
vi.mock("./tanstackPreviewDurableRecovery.js",()=>({createTanstackRecoveryJournal:()=>({runId:"fixture",current:{containerId:null,browserContainerId:null},write:mock.write,clear:mock.clear})}));
vi.mock("../../lib/env.js",()=>({env:{workspaceRoot:"/fixture"}}));
vi.mock("./runtimeDependencyExport.js",()=>({mintDependencyExportTicket:vi.fn()}));
vi.mock("./standaloneCompiledCandidateCache.js",()=>({collectStandaloneCompiledCandidate:mock.collect,rememberStandaloneCompiledCandidate:mock.remember,takeStandaloneCompiledCandidate:mock.take,restoreStandaloneCompiledCandidate:mock.restore,standaloneCompiledCandidateKey:mock.key}));
vi.mock("../execution/sandboxProfile.js",()=>({resolveSandboxProfile:()=>({image:"fixture"})}));
import {executeTanstackWorkerVerificationCompiler,executeTanstackWorkerVerificationRuntime} from "./tanstackWorkerBuild.js";
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project-fixture",sourceVersion:2,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:PROJECT_DEPENDENCY_APPROVAL_PATH,content:"signed-fixture"}]};
const scope={ownerKey:"u:"+"a".repeat(64),projectId:request.buildProjectId,sourceVersion:2,environment:"verification" as const,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:[]})).digest("hex")};
beforeEach(()=>{vi.clearAllMocks();mock.layerIdentity=undefined;mock.collect.mockReset();mock.take.mockReset();mock.restore.mockReset();vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");vi.stubEnv("ZOEBUILD_GENERAL_WORKER_VERIFICATION","1");vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_COMPILER_SCOPE",undefined);vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_PILOT_SCOPE",undefined);});
afterEach(()=>vi.unstubAllEnvs());
describe("exact compiler-only Worker",()=>{
 it("runs existing Prisma generation and full compiler, cleans up and never starts runtime or migration",async()=>{
  const receipt=await executeTanstackWorkerVerificationCompiler(request,scope.ownerKey,scope);
  expect(receipt).toEqual({state:"database-compiler-verified-unpromoted",projectId:scope.projectId,sourceVersion:2,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256});
  expect(mock.authorize).toHaveBeenCalledOnce();expect(mock.prisma).toHaveBeenCalledOnce();
  expect(mock.build.mock.calls.map(([a])=>a.command)).toEqual([["pnpm","exec","vite","build"],["pnpm","exec","tsc","--noEmit"]]);
  expect(mock.release).toHaveBeenCalledOnce();expect(mock.cleanup).toHaveBeenCalledOnce();expect(mock.clear).toHaveBeenCalledOnce();
  expect(mock.migration).not.toHaveBeenCalled();expect(mock.smoke).not.toHaveBeenCalled();expect(mock.artifact).not.toHaveBeenCalled();
 });
 it("rejects mismatched candidate scope before workspace allocation",async()=>{
  await expect(executeTanstackWorkerVerificationCompiler(request,scope.ownerKey,{...scope,snapshotSha256:"b".repeat(64)})).rejects.toThrow("APP_DATABASE_COMPILER_ADMISSION_DENIED");
  expect(mock.workspace).not.toHaveBeenCalled();expect(mock.prisma).not.toHaveBeenCalled();
 });
 it("rejects a different actor and a non-ZoeBuild pool",async()=>{
  await expect(executeTanstackWorkerVerificationCompiler(request,"u:"+"b".repeat(64),scope)).rejects.toThrow("APP_DATABASE_COMPILER_ADMISSION_DENIED");
  vi.stubEnv("RUNNER_EXECUTION_POOL","learning");
  await expect(executeTanstackWorkerVerificationCompiler(request,scope.ownerKey,scope)).rejects.toThrow("General Worker verification admission refused.");
  expect(mock.workspace).not.toHaveBeenCalled();expect(mock.prisma).not.toHaveBeenCalled();
 });
 it("rejects an unsigned candidate before allocating a workspace",async()=>{
  const unsigned={...request,files:[]};
  const candidate={...scope,snapshotSha256:createHash("sha256").update(JSON.stringify({files:unsigned.files,binaryFiles:[]})).digest("hex")};
  await expect(executeTanstackWorkerVerificationCompiler(unsigned,scope.ownerKey,candidate)).rejects.toThrow("APP_DATABASE_COMPILER_ADMISSION_DENIED");
  expect(mock.workspace).not.toHaveBeenCalled();expect(mock.prisma).not.toHaveBeenCalled();
 });
 it("preserves compiler failure after cleanup without a runtime receipt",async()=>{
  const failure=new TrustedProductionBuildStepFailure("build","nonzero-exit");
  mock.build.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);
  await expect(executeTanstackWorkerVerificationCompiler(request,scope.ownerKey,scope)).rejects.toBe(failure);
  expect(mock.cleanup).toHaveBeenCalledOnce();expect(mock.clear).toHaveBeenCalledOnce();expect(mock.release).toHaveBeenCalledOnce();expect(mock.smoke).not.toHaveBeenCalled();expect(mock.migration).not.toHaveBeenCalled();
 });
 it("retains only after successful cleanup, and runs real smoke orchestration on an exact retained artifact",async()=>{
  mock.layerIdentity="d".repeat(64);const candidate={artifactSha256:"e".repeat(64)};mock.collect.mockResolvedValue(candidate);
  await executeTanstackWorkerVerificationCompiler(request,scope.ownerKey,scope);
  expect(mock.remember).toHaveBeenCalledWith("compiled-key",candidate);
  expect(mock.remember.mock.invocationCallOrder[0]).toBeGreaterThan(mock.clear.mock.invocationCallOrder[0]!);
  mock.build.mockClear();mock.prisma.mockClear();mock.take.mockReturnValue(candidate);
  const artifact={sha256:candidate.artifactSha256};mock.restore.mockResolvedValue(artifact);
  mock.smoke.mockResolvedValue({state:"passed",browserSmoke:"passed",standaloneRenderSmoke:true,artifactSha256:artifact.sha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2});
  const plan={scope,openRuntimeBinding:vi.fn()};
  const receipt=await executeTanstackWorkerVerificationRuntime({...request,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS},scope.ownerKey,plan);
  expect(receipt.state).toBe("database-runtime-smoke-verified-unpromoted");expect(mock.prisma).not.toHaveBeenCalled();expect(mock.build).not.toHaveBeenCalled();
  expect(mock.restore).toHaveBeenCalledWith(candidate,"/fixture/workspace");expect(mock.smoke).toHaveBeenCalledWith(expect.objectContaining({artifact,databaseRuntime:plan}));
  expect(mock.mountpoints).toHaveBeenCalledExactlyOnceWith("/fixture/workspace",["node_modules"]);
  expect(mock.mountpoints.mock.invocationCallOrder[0]).toBeLessThan(mock.restore.mock.invocationCallOrder[0]!);
  expect(mock.restore.mock.invocationCallOrder[0]).toBeLessThan(mock.smoke.mock.invocationCallOrder[0]!);
 });
 it("fails closed before runtime or restore when cached mountpoint preparation rejects",async()=>{
  mock.layerIdentity="d".repeat(64);mock.take.mockReturnValue({artifactSha256:"e".repeat(64)});
  mock.mountpoints.mockRejectedValueOnce(Error("Unsafe workspace runtime directory"));
  const plan={scope,openRuntimeBinding:vi.fn()};
  await expect(executeTanstackWorkerVerificationRuntime({...request,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS},scope.ownerKey,plan)).rejects.toThrow("Unsafe workspace runtime directory");
  expect(mock.restore).not.toHaveBeenCalled();expect(mock.smoke).not.toHaveBeenCalled();expect(plan.openRuntimeBinding).not.toHaveBeenCalled();
  expect(mock.prisma).not.toHaveBeenCalled();expect(mock.build).not.toHaveBeenCalled();
  expect(mock.cleanup).toHaveBeenCalledOnce();expect(mock.release).toHaveBeenCalledOnce();expect(mock.clear).toHaveBeenCalledOnce();
 });
 it("keeps the cache-miss compiler path unchanged",async()=>{
  mock.layerIdentity="d".repeat(64);mock.take.mockReturnValue(null);
  const artifact={sha256:"e".repeat(64)};mock.artifact.mockResolvedValue(artifact);
  mock.smoke.mockResolvedValue({state:"passed",browserSmoke:"passed",standaloneRenderSmoke:true,artifactSha256:artifact.sha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2});
  const receipt=await executeTanstackWorkerVerificationRuntime({...request,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS},scope.ownerKey,{scope,openRuntimeBinding:vi.fn()});
  expect(receipt.state).toBe("database-runtime-smoke-verified-unpromoted");
  expect(mock.mountpoints).not.toHaveBeenCalled();expect(mock.restore).not.toHaveBeenCalled();expect(mock.prisma).toHaveBeenCalledOnce();expect(mock.build).toHaveBeenCalledTimes(2);

 });
 it("does not publish a compiled candidate when strict workspace cleanup fails",async()=>{
  mock.layerIdentity="d".repeat(64);mock.collect.mockResolvedValue({artifactSha256:"e".repeat(64)});mock.cleanup.mockRejectedValueOnce(Error("cleanup failed"));
  await expect(executeTanstackWorkerVerificationCompiler(request,scope.ownerKey,scope)).rejects.toThrow("cleanup failed");expect(mock.remember).not.toHaveBeenCalled();expect(mock.clear).not.toHaveBeenCalled();
 });

});
