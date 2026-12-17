import {StandaloneRuntimeBrowserRejection} from "./standaloneRuntimeBrowserRejection.js";
import type {StandalonePrivateApiCheck} from "./standalonePrivateApiChecks.js";
import {createHash} from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";

const m=vi.hoisted(()=>({
  generateClient:vi.fn(),migrate:vi.fn(),authorize:vi.fn(),identity:vi.fn(),key:vi.fn(),prepare:vi.fn(),execute:vi.fn(),smoke:vi.fn(),registered:vi.fn(),
  cleanup:vi.fn(),release:vi.fn(),journal:vi.fn(),workspace:vi.fn(),artifact:vi.fn(),
  store:{lookup:vi.fn()},current:{workspaceDir:null as string|null,containerId:null as string|null,browserContainerId:null as string|null},
}));
vi.mock("./standalonePrismaClientGeneration.js",async importOriginal=>{
 const actual=await importOriginal<typeof import("./standalonePrismaClientGeneration.js")>();
 return {...actual,runStandalonePrismaClientGeneration:m.generateClient};
});
vi.mock("./registeredStarterDependencyLayer.js",()=>({registeredStarterDependencyLayer:m.registered}));
vi.mock("./tanstackPreviewSourceAuthorization.js",()=>({authorizeTanstackBuildDependencies:m.authorize}));
vi.mock("./tanstackPreviewIdentity.js",()=>({resolveTanstackPreviewIdentity:m.identity}));
vi.mock("./tanstackPreviewDockerDriver.js",()=>({prepareTanstackPreviewDependencies:m.prepare,tanstackPreviewDependencyKey:m.key}));
vi.mock("./previewDependencyLayerStore.js",()=>({previewDependencyLayerStore:m.store}));
vi.mock("./executeProductionBuild.js",()=>({executeBuildStep:m.execute}));
vi.mock("./standaloneVerificationMigration.js",()=>({runStandaloneVerificationMigration:m.migrate}));
vi.mock("./tanstackWorkerRuntimeSmoke.js",()=>({runTanstackWorkerRuntimeSmoke:m.smoke}));
vi.mock("../workspace/createWorkspace.js",()=>({createWorkspace:m.workspace}));
vi.mock("../workspace/cleanupWorkspace.js",()=>({cleanupWorkspaceNow:m.cleanup}));
vi.mock("../workspace/workspacePermissions.js",()=>({ensureWorkspaceWritableForShellUser:vi.fn(async()=>{})}));
vi.mock("./tanstackWorkerArtifact.js",()=>({readTanstackWorkerArtifact:m.artifact}));
vi.mock("./tanstackPreviewDurableRecovery.js",()=>({createTanstackRecoveryJournal:m.journal}));
import { executeTanstackWorkerBuild, executeTanstackWorkerVerificationMigration, executeTanstackWorkerDevelopmentMigration, executeTanstackWorkerVerificationRuntime } from "./tanstackWorkerBuild.js";
const actor=`u:${"a".repeat(64)}`;
const image=`sha256:${"b".repeat(64)}`;
const lease={nodeModulesDir:`/workspaces/.zoebuild-preview-dependency-layers-v1/${"c".repeat(64)}/node_modules`,release:m.release};
const workspaceDir="/workspaces/fixture";
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"gen6h-test",sourceVersion:1,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[
  {path:"package.json",content:JSON.stringify({packageManager:"pnpm@10.33.0",scripts:{build:"vite build && tsc --noEmit"}})},
  {path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"},
  {path:"vite.config.ts",content:"export default {}"},
  {path:"tsconfig.json",content:"{}"},
  {path:"src/router.tsx",content:"export {}"},
  {path:"src/routes/__root.tsx",content:"export {}"},
  {path:"zoebuild-dependency-approval.json",content:"signed-fixture"},
]};
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");vi.stubEnv("ZOEBUILD_GENERAL_WORKER_VERIFICATION","1");vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","0");vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_API_PLAN_SHA256",undefined);
  Object.assign(m.current,{workspaceDir:null,containerId:null,browserContainerId:null});
  m.identity.mockResolvedValue({runtimeImageId:image});m.key.mockReturnValue("c".repeat(64));
  m.prepare.mockResolvedValue({mode:"hit",lease});
  m.registered.mockResolvedValue(null);
  m.store.lookup.mockResolvedValue({outcome:"miss",lease:null,verificationMs:null});
  m.workspace.mockImplementation(async (_files,options)=>{await options.onWorkspaceAllocated(workspaceDir);return workspaceDir;});
  m.journal.mockImplementation(()=>({runId:"run",current:m.current,write:async(update={})=>{Object.assign(m.current,update);},clear:async()=>{}}));
  m.smoke.mockResolvedValue({state:"passed"});m.artifact.mockResolvedValue({sha256:"artifact"});
  m.execute.mockImplementation(async(args)=>{await args.onContainerCreated("compiler");await args.onContainerRemoved();});
});
afterEach(()=>{vi.unstubAllEnvs();});
describe("Worker verified dependency reuse orchestration",()=>{
  it("authorizes the owner, skips install on hit, and pins both compilers and smoke",async()=>{
    await executeTanstackWorkerBuild(request,true,actor);
    expect(m.authorize).toHaveBeenCalledWith(request);
    expect(m.authorize.mock.invocationCallOrder[0]).toBeLessThan(m.prepare.mock.invocationCallOrder[0]!);
    expect(m.key).toHaveBeenCalledWith(actor,request,{runtimeImageId:image},"standard");
    expect(m.prepare).toHaveBeenCalledWith(expect.objectContaining({store:m.store,key:"c".repeat(64),workspaceDir,pinPublishedForRuntime:true}));
    expect(m.execute.mock.calls.map(([a])=>a.command)).toEqual([["pnpm","exec","vite","build"],["pnpm","exec","tsc","--noEmit"]]);
    for(const [a] of m.execute.mock.calls) expect(a).toMatchObject({dependencyLease:lease,immutableImageId:image,strictCleanup:true});
    expect(m.smoke).toHaveBeenCalledWith(expect.objectContaining({dependencies:{immutableImageId:image,dependencyLease:lease}}));
    expect(m.release).toHaveBeenCalledOnce();
    expect(m.smoke.mock.invocationCallOrder[0]).toBeLessThan(m.release.mock.invocationCallOrder[0]!);
    expect(m.release.mock.invocationCallOrder[0]).toBeLessThan(m.cleanup.mock.invocationCallOrder[0]!);
  });
  it("attests the exact mounted tree after smoke and before release",async()=>{
    const attest=vi.fn(async()=>({format:"zoebuild-dependency-tree-v1" as const,treeSha256:"d".repeat(64),treeBytes:13,treeEntries:4}));
    m.prepare.mockResolvedValue({mode:"hit",lease:{...lease,attestRuntimeTree:attest}});m.artifact.mockResolvedValue({sha256:"e".repeat(64)});
    const r=await executeTanstackWorkerBuild(request,true,actor);expect(r.runtimeDependencies).toMatchObject({layerKey:"c".repeat(64),runtimeImageId:image,artifactSha256:"e".repeat(64),treeSha256:"d".repeat(64),snapshotSha256:r.snapshotSha256});
    expect(m.smoke.mock.invocationCallOrder[0]).toBeLessThan(attest.mock.invocationCallOrder[0]!);expect(attest.mock.invocationCallOrder[0]).toBeLessThan(m.release.mock.invocationCallOrder[0]!);
    m.prepare.mockResolvedValue({mode:"hit",lease:{...lease,attestRuntimeTree:async()=>null}});await expect(executeTanstackWorkerBuild(request,true,actor)).rejects.toThrow("no longer matches");
  });
  it("cold installs once without a dependency mount, then uses that private workspace",async()=>{
    m.prepare.mockImplementation(async input=>{await input.install();return {mode:"private-install",lease:null};});
    await executeTanstackWorkerBuild(request,true,actor);
    expect(m.execute).toHaveBeenCalledTimes(3);
    expect(m.execute.mock.calls[0]![0]).toMatchObject({step:"install",immutableImageId:image});
    for(const [a] of m.execute.mock.calls) expect(a.dependencyLease).toBeUndefined();
    expect(m.smoke).toHaveBeenCalledWith(expect.objectContaining({dependencies:{immutableImageId:image}}));
    expect(m.release).not.toHaveBeenCalled();
  });
  it("prepares reviewed native dependencies only on a signed cold install, before publication",async()=>{
    const prismaRequest={...request,files:request.files.map(f=>f.path==="package.json"?{...f,content:JSON.stringify({...JSON.parse(f.content),devDependencies:{prisma:"7.8.0"}})}:f)};
    m.prepare.mockImplementation(async input=>{await input.install();return {mode:"private-install",lease:null};});
    await executeTanstackWorkerBuild(prismaRequest,true,actor);
    expect(m.execute).toHaveBeenCalledTimes(4);
    expect(m.execute.mock.calls[0]![0]).toMatchObject({step:"install",command:["pnpm","install","--frozen-lockfile","--ignore-scripts"]});
    expect(m.execute.mock.calls[1]![0]).toMatchObject({step:"install",immutableImageId:image,strictCleanup:true});
    expect(m.execute.mock.calls[1]![0].command.slice(0,3)).toEqual(["node","--input-type=commonjs","-e"]);
    expect(m.execute.mock.calls[1]![0].command.at(-1)).toBe("prepare");
    m.execute.mockClear();m.prepare.mockResolvedValue({mode:"hit",lease});
    await executeTanstackWorkerBuild(prismaRequest,true,actor);
    expect(m.execute).toHaveBeenCalledTimes(2);
  });
  it("generates a canonical Prisma client before compiling a signed saved production build",async()=>{
    const prismaRequest={...request,files:[...request.files.map(f=>f.path==="package.json"?{...f,content:JSON.stringify({...JSON.parse(f.content),dependencies:{"@prisma/client":"7.8.0"},devDependencies:{prisma:"7.8.0"}})}:f),{path:"prisma.config.ts",content:"export default {}"},{path:"prisma/schema.prisma",content:"generator client { provider = \"prisma-client\" }"}]};
    m.generateClient.mockImplementation(async (_request,_dir,execute)=>{await execute(["fixture-client-generation"]);});
    await executeTanstackWorkerBuild(prismaRequest,true,actor);
    expect(m.generateClient).toHaveBeenCalledOnce();
    expect(m.execute.mock.calls.map(([a])=>a.command)).toEqual([["fixture-client-generation"],["pnpm","exec","vite","build"],["pnpm","exec","tsc","--noEmit"]]);
    for(const [a] of m.execute.mock.calls)expect(a).toMatchObject({dependencyLease:lease,immutableImageId:image,strictCleanup:true});
    m.generateClient.mockClear();
    await executeTanstackWorkerBuild({...prismaRequest,files:prismaRequest.files.filter(f=>f.path!=="zoebuild-dependency-approval.json")},true,actor);
    expect(m.generateClient).not.toHaveBeenCalled();
  });
  it("does not share unsigned fixtures or admit a bad signed identity",async()=>{
    const unsigned={...request,files:request.files.filter(f=>f.path!=="zoebuild-dependency-approval.json")};
    await executeTanstackWorkerBuild(unsigned,true,actor);
    expect(m.prepare).not.toHaveBeenCalled();expect(m.execute).toHaveBeenCalledTimes(3);
    m.authorize.mockImplementation(()=>{throw new Error("invalid approval");});
    await expect(executeTanstackWorkerBuild(request,true,actor)).rejects.toThrow("invalid approval");
    await expect(executeTanstackWorkerBuild(request,true,"bad")).rejects.toThrow("owner required");
    expect(m.prepare).not.toHaveBeenCalled();expect(m.execute).toHaveBeenCalledTimes(3);
  });
  it("releases a lease after a compiler error only when teardown succeeded",async()=>{
    m.execute.mockRejectedValueOnce(new Error("compiler failed"));
    await expect(executeTanstackWorkerBuild(request,true,actor)).rejects.toThrow("compiler failed");
    expect(m.release).toHaveBeenCalledOnce();expect(m.cleanup).toHaveBeenCalledOnce();expect(m.smoke).not.toHaveBeenCalled();
  });
  it("retains the lease and journal if a compiler container survives strict teardown",async()=>{
    m.execute.mockImplementationOnce(async a=>{await a.onContainerCreated("survivor");throw new Error("remove failed");});
    await expect(executeTanstackWorkerBuild(request,true,actor)).rejects.toThrow("requires Runner reconciliation");
    expect(m.release).not.toHaveBeenCalled();expect(m.cleanup).not.toHaveBeenCalled();
    expect(m.current.containerId).toBe("survivor");
  });
});

const migrationScope={ownerKey:actor,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,environment:"verification" as const,
 attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:[]})).digest("hex")};
describe("canonical migration-only worker lifecycle",()=>{
 it("reuses signed dependencies and cleanup without returning a build or running runtime smoke",async()=>{
  const receipt={state:"migration-complete",attemptId:migrationScope.attemptId,snapshotSha256:migrationScope.snapshotSha256,sourceVersion:request.sourceVersion,projectId:request.buildProjectId};
  m.migrate.mockResolvedValue(receipt);const open=vi.fn();
  const result=await executeTanstackWorkerVerificationMigration(request,actor,{scope:migrationScope,openMigrationBinding:open});
  expect(result).toEqual(receipt);expect(m.migrate).toHaveBeenCalledOnce();expect(m.migrate).toHaveBeenCalledWith(expect.objectContaining({scope:migrationScope,workspaceDir,dependencyLease:lease,immutableImageId:image,openMigrationBinding:open}));
  expect(m.execute).not.toHaveBeenCalled();expect(m.smoke).not.toHaveBeenCalled();expect(m.artifact).not.toHaveBeenCalled();expect(m.release).toHaveBeenCalledOnce();expect(m.cleanup).toHaveBeenCalledOnce();
 });
 it("rejects wrong owner and snapshot before workspace creation",async()=>{
  const open=vi.fn();await expect(executeTanstackWorkerVerificationMigration(request,"u:"+"f".repeat(64),{scope:migrationScope,openMigrationBinding:open})).rejects.toThrow("APP_DATABASE_MIGRATION_ADMISSION_DENIED");
  await expect(executeTanstackWorkerVerificationMigration(request,actor,{scope:{...migrationScope,snapshotSha256:"b".repeat(64)},openMigrationBinding:open})).rejects.toThrow("APP_DATABASE_MIGRATION_ADMISSION_DENIED");
  expect(m.workspace).not.toHaveBeenCalled();expect(m.migrate).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
 });
 it("keeps the journal and dependency lease when migration cleanup is unconfirmed",async()=>{
  m.migrate.mockImplementationOnce(async input=>{await input.onContainerCreated("surviving-migration");throw Error("remove failed");});
  await expect(executeTanstackWorkerVerificationMigration(request,actor,{scope:migrationScope,openMigrationBinding:vi.fn()})).rejects.toThrow("requires Runner reconciliation");
  expect(m.release).not.toHaveBeenCalled();expect(m.cleanup).not.toHaveBeenCalled();expect(m.current.containerId).toBe("surviving-migration");
 });
});

describe("Private standalone runtime Worker lifecycle",()=>{
 function runtime(){
  const candidate:ProductionBuildJobRequestV1={...request,browserChecks:[{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"fixture"}]};
  const scope={ownerKey:actor,projectId:candidate.buildProjectId,sourceVersion:candidate.sourceVersion,environment:"verification" as const,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:createHash("sha256").update(JSON.stringify({files:candidate.files,binaryFiles:candidate.binaryFiles??[]})).digest("hex")};
  const identity=`${scope.projectId}:${scope.sourceVersion}:${scope.attemptId}:${scope.snapshotSha256}`;
  vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","1");vi.stubEnv("ZOEBUILD_AGENT_FUNCTIONAL_VERIFICATION","1");vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_PILOT_SCOPE",identity);vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_RUNTIME_SCOPE",identity);
  const planSha256=createHash("sha256").update(JSON.stringify(candidate.browserChecks)).digest("hex"),plan={scope,openRuntimeBinding:vi.fn(async()=>({isOpen:()=>true,close:async()=>{}}))};
  m.smoke.mockResolvedValue({state:"passed",artifactSha256:"artifact",browserSmoke:"passed",functionalVerification:{planSha256,stepsPassed:2}});
  return {candidate,plan,planSha256};
 }
 it("compiles with no database grant and returns only runtime evidence after browser verification",async()=>{
  const f=runtime(),r=await executeTanstackWorkerVerificationRuntime(f.candidate,actor,f.plan);
  expect(r).toMatchObject({state:"database-runtime-browser-verified-unpromoted",snapshotSha256:f.plan.scope.snapshotSha256,attemptId:f.plan.scope.attemptId,functionalVerification:{planSha256:f.planSha256,stepsPassed:2}});
  expect(r).not.toHaveProperty("artifact");expect(r).not.toHaveProperty("dependencyExportTicket");expect(m.execute).toHaveBeenCalledTimes(2);expect(m.migrate).not.toHaveBeenCalled();
  for(const [a] of m.execute.mock.calls)expect(a).not.toHaveProperty("databaseRuntime");
  expect(m.smoke).toHaveBeenCalledWith(expect.objectContaining({databaseRuntime:f.plan}));expect(m.cleanup).toHaveBeenCalledOnce();
 });
 it("rejects private API plans and unexpected API evidence",async()=>{
  const f=runtime(),apiChecks:StandalonePrivateApiCheck[]=[{method:"POST",path:"/api/login",session:"a",bodyJson:'{"synthetic":true}',status:200,expectJson:{keys:["ok"],value:true}}];
  await expect(executeTanstackWorkerVerificationRuntime(f.candidate,actor,{...f.plan,apiChecks})).rejects.toThrow("APP_DATABASE_API_PLAN_DENIED");expect(m.workspace).not.toHaveBeenCalled();
  m.smoke.mockResolvedValue({state:"passed",artifactSha256:"artifact",browserSmoke:"passed",functionalVerification:{planSha256:f.planSha256,stepsPassed:2},privateApiVerification:{planSha256:"a".repeat(64),stepsPassed:1}});
  await expect(executeTanstackWorkerVerificationRuntime(f.candidate,actor,f.plan)).rejects.toThrow("APP_DATABASE_API_VERIFICATION_FAILED");
 });
 it("denies mismatched runtime identity and browser evidence",async()=>{
  const f=runtime();await expect(executeTanstackWorkerVerificationRuntime(f.candidate,actor,{...f.plan,scope:{...f.plan.scope,snapshotSha256:"f".repeat(64)}})).rejects.toThrow("APP_DATABASE_RUNTIME_ADMISSION_DENIED");expect(m.workspace).not.toHaveBeenCalled();
  m.smoke.mockResolvedValue({state:"passed",artifactSha256:"artifact",browserSmoke:"passed",functionalVerification:{planSha256:"f".repeat(64),stepsPassed:2}});
  await expect(executeTanstackWorkerVerificationRuntime(f.candidate,actor,f.plan)).rejects.toThrow("APP_DATABASE_RUNTIME_VERIFICATION_FAILED");expect(m.cleanup).toHaveBeenCalledOnce();
 });
 it("returns bounded rejection only after worker cleanup succeeds",async()=>{
  const f=runtime(),artifactSha256="a".repeat(64),failure={state:"failed",stage:"browser",artifactSha256,browserDiagnostic:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalVerification:{planSha256:f.planSha256,failedStep:0}};
  m.artifact.mockResolvedValue({sha256:artifactSha256});m.smoke.mockResolvedValue(failure);
  await expect(executeTanstackWorkerVerificationRuntime(f.candidate,actor,f.plan)).rejects.toBeInstanceOf(StandaloneRuntimeBrowserRejection);expect(m.cleanup).toHaveBeenCalledOnce();
  m.cleanup.mockRejectedValueOnce(Error("workspace cleanup failed"));await expect(executeTanstackWorkerVerificationRuntime(f.candidate,actor,f.plan)).rejects.toThrow("workspace cleanup failed");
  m.smoke.mockResolvedValue({...failure,functionalVerification:{planSha256:"f".repeat(64),failedStep:0}});
  await expect(executeTanstackWorkerVerificationRuntime(f.candidate,actor,f.plan)).rejects.not.toBeInstanceOf(StandaloneRuntimeBrowserRejection);
 });

});

import {sharedPreviewProjectDrains} from "./sharedPreviewRuntimeState.js";
describe("canonical development migration worker",()=>{
 it("requires the live claimed drain and reuses the same migration-only worker and cleanup",async()=>{const identity={ownerKey:migrationScope.ownerKey,projectId:migrationScope.projectId,sourceVersion:migrationScope.sourceVersion,attemptId:migrationScope.attemptId,snapshotSha256:migrationScope.snapshotSha256};vi.stubEnv("ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_SCOPE",`${identity.projectId}:${identity.sourceVersion}:${identity.attemptId}:${identity.snapshotSha256}`);const d=sharedPreviewProjectDrains.beginMigrationDrain(identity),scope={...d,environment:"development" as const};const open=vi.fn();try{await expect(executeTanstackWorkerDevelopmentMigration(request,actor,{scope,openMigrationBinding:open})).rejects.toThrow("APP_DATABASE_MIGRATION_ADMISSION_DENIED");expect(m.workspace).not.toHaveBeenCalled();sharedPreviewProjectDrains.markMigrationDrainReady(d);sharedPreviewProjectDrains.claimMigrationExecution(d);const receipt={state:"migration-complete",attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,sourceVersion:scope.sourceVersion,projectId:scope.projectId};m.migrate.mockResolvedValue(receipt);expect(await executeTanstackWorkerDevelopmentMigration(request,actor,{scope,openMigrationBinding:open})).toEqual(receipt);expect(m.migrate).toHaveBeenCalledWith(expect.objectContaining({scope,openMigrationBinding:open,dependencyLease:lease,immutableImageId:image}));expect(m.release).toHaveBeenCalledOnce();expect(m.cleanup).toHaveBeenCalledOnce();expect(m.smoke).not.toHaveBeenCalled();expect(m.artifact).not.toHaveBeenCalled();}finally{sharedPreviewProjectDrains.reset();}});
});

it("uses registry-only workspace on an initial miss and exact shared key after authorization",async()=>{
  const files=request.files.filter(f=>f.path==="package.json"||f.path==="pnpm-lock.yaml");
  const key="d".repeat(64);m.registered.mockResolvedValue({key,files});
  await executeTanstackWorkerBuild(request,true,actor);
  expect(m.authorize.mock.invocationCallOrder[0]).toBeLessThan(m.registered.mock.invocationCallOrder[0]!);
  expect(m.workspace.mock.calls[0]?.[0]).toEqual(files);
  expect(m.prepare).toHaveBeenCalledWith(expect.objectContaining({key,registeredSource:{files:request.files,trustedFiles:files}}));
  expect(m.execute.mock.calls.map(([a])=>a.command)).toEqual([["pnpm","exec","vite","build"],["pnpm","exec","tsc","--noEmit"]]);
});


describe("GEN12K4 registered warm workspace",()=>{
  const key="d".repeat(64);
  const files=request.files.filter(f=>f.path==="package.json"||f.path==="pnpm-lock.yaml");
  beforeEach(()=>{m.registered.mockResolvedValue({key,files});m.store.lookup.mockResolvedValue({outcome:"hit",lease,verificationMs:1});});
  it("acquires after authorization, writes full source once, and never enters shared publication",async()=>{
    const progress=vi.fn();
    await executeTanstackWorkerBuild(request,true,actor,progress);
    expect(m.store.lookup).toHaveBeenCalledExactlyOnceWith(key);
    expect(m.authorize.mock.invocationCallOrder[0]).toBeLessThan(m.store.lookup.mock.invocationCallOrder[0]!);
    expect(m.store.lookup.mock.invocationCallOrder[0]).toBeLessThan(m.workspace.mock.invocationCallOrder[0]!);
    expect(m.workspace).toHaveBeenCalledOnce();expect(m.workspace.mock.calls[0]?.[0]).toEqual(request.files);
    expect(m.prepare).not.toHaveBeenCalled();
    expect(m.execute.mock.calls.map(([a])=>a.command)).toEqual([["pnpm","exec","vite","build"],["pnpm","exec","tsc","--noEmit"]]);
    for(const [a] of m.execute.mock.calls)expect(a).toMatchObject({dependencyLease:lease,immutableImageId:image,strictCleanup:true});
    expect(m.release).toHaveBeenCalledOnce();expect(m.cleanup).toHaveBeenCalledOnce();
    expect(progress).not.toHaveBeenCalledWith("registered-dependency-lookup");
  });
  it("returns the verified lease if source allocation fails before execution",async()=>{
    m.workspace.mockRejectedValueOnce(Error("quota exceeded"));
    await expect(executeTanstackWorkerBuild(request,true,actor)).rejects.toThrow("quota exceeded");
    expect(m.release).toHaveBeenCalledOnce();expect(m.prepare).not.toHaveBeenCalled();expect(m.execute).not.toHaveBeenCalled();
  });
  it("retains the pre-acquired registered lease if a compiler survives strict teardown",async()=>{
    m.execute.mockImplementationOnce(async args=>{
      await args.onContainerCreated("compiler");
      throw Error("teardown unconfirmed");
    });
    await expect(executeTanstackWorkerBuild(request,true,actor)).rejects.toThrow("Worker build cleanup requires Runner reconciliation.");
    expect(m.store.lookup).toHaveBeenCalledExactlyOnceWith(key);
    expect(m.prepare).not.toHaveBeenCalled();
    expect(m.release).not.toHaveBeenCalled();
    expect(m.cleanup).not.toHaveBeenCalled();
    expect(m.current.containerId).toBe("compiler");
    expect(m.current.workspaceDir).toBe(workspaceDir);
  });
  it("does not start source allocation when verification rejects",async()=>{
    m.store.lookup.mockRejectedValueOnce(Error("verification failed"));
    await expect(executeTanstackWorkerBuild(request,true,actor)).rejects.toThrow("verification failed");
    expect(m.workspace).not.toHaveBeenCalled();expect(m.execute).not.toHaveBeenCalled();expect(m.prepare).not.toHaveBeenCalled();
  });
});
