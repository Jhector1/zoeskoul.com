import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {sealProjectDependencies} from "@zoeskoul/build-preparation";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {runStandaloneVerificationMigration} from "./standaloneVerificationMigration.js";
import {trustedPrismaNativeToolCommand} from "./trustedBuildOperations.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(()=>({options:null as any,created:[] as any[],removeFailure:false,remove:vi.fn(),start:vi.fn(),wait:vi.fn()}));
vi.mock("../../lib/env.js",async original=>{const {env}=await original<typeof import("../../lib/env.js")>();return {env:{...env,execUid:1000,execGid:0,workspaceFilesystemPolicy:"shared-group-v1"}};});
vi.mock("../docker/dockerClient.js",()=>({docker:{createContainer:vi.fn(async(options:unknown)=>{mock.options=options;mock.created.push(options);return {id:`fixture-container-${mock.created.length}`,start:mock.start,wait:mock.wait,remove:mock.remove};})}}));
vi.mock("./trustedBuildFailureDiagnostics.js",()=>({reportTrustedBuildFailure:vi.fn(async()=>undefined),trustedBuildFeedbackTool:vi.fn()}));
import { executeBuildStep } from "./executeProductionBuild.js";
import { openStandaloneDatabaseSandbox, STANDALONE_PRISMA_MIGRATION_COMMAND, type StandaloneDatabaseSandbox, type StandaloneVerificationExecutionScope } from "./standaloneDatabaseSandbox.js";
const roots:string[]=[],bindings:StandaloneDatabaseSandbox[]=[];
const scope:StandaloneVerificationExecutionScope={ownerKey:`u:${"a".repeat(64)}`,projectId:"synthetic-project",sourceVersion:1,environment:"verification",attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
const database=`zb_${"b".repeat(40)}`;
async function binding(executionScope:StandaloneVerificationExecutionScope=scope){const root=await fs.realpath(await fs.mkdtemp(path.join(await fs.realpath("/tmp"),"zb-run-")));roots.push(root);await fs.chown(root,process.getuid!(),process.getgid!());await fs.chmod(root,0o2770);const stat=await fs.lstat(root);expect(stat.uid).toBe(process.getuid!());expect(stat.gid).toBe(process.getgid!());expect(stat.mode&0o7777).toBe(0o2770);const b=await openStandaloneDatabaseSandbox({workspaceRoot:root,pool:"zoebuild",filesystemPolicy:"shared-group-v1",sandboxUser:"1000:0",scope:executionScope,target:{database,username:database+"_m",purpose:"migration",host:"127.0.0.1",port:5432,caPem:"-----BEGIN CERTIFICATE-----"},password:"1".repeat(64),leaseMs:5000,authorize:async()=>true});bindings.push(b);return {root,b};}
const args=(b:StandaloneDatabaseSandbox)=>({workspaceDir:"/fixture/workspace",command:STANDALONE_PRISMA_MIGRATION_COMMAND,step:"build" as const,strictCleanup:true,tanstackRunId:"fixture-run",immutableImageId:`sha256:${"a".repeat(64)}`,onContainerCreated:vi.fn(async(_id:string)=>{}),onContainerRemoved:vi.fn(async(_id:string)=>{}),databaseMigrationBinding:{binding:b,scope}});
beforeEach(()=>{mock.options=null;mock.created.length=0;mock.remove.mockReset().mockResolvedValue(undefined);mock.start.mockReset().mockResolvedValue(undefined);mock.wait.mockReset().mockResolvedValue({StatusCode:0});});
afterEach(async()=>{vi.unstubAllEnvs();for(const b of bindings.splice(0))await b.close();for(const r of roots.splice(0))await fs.rm(r,{recursive:true,force:true});});
describe("standalone migration through canonical one-shot executor",()=>{
 it("uses one private socket, fixed migration argv and strict cleanup",async()=>{const {b,root}=await binding();const request=args(b);await executeBuildStep(request);expect(mock.options.Cmd).toEqual(STANDALONE_PRISMA_MIGRATION_COMMAND);expect(mock.options.HostConfig.NetworkMode).toBe("none");expect(mock.options.HostConfig.Binds[0]).toBe("/fixture/workspace:/workspace:ro");expect(mock.options.HostConfig.LogConfig).toEqual({Type:"none",Config:{}});expect(mock.options.HostConfig.Mounts).toHaveLength(1);expect(mock.options.HostConfig.Mounts[0]).toMatchObject({Type:"bind",Target:"/run/zoe-app-db",ReadOnly:true});expect(mock.options.Env.filter((e:string)=>e.startsWith("DATABASE_URL="))).toHaveLength(1);expect(request.onContainerCreated).toHaveBeenCalledOnce();expect(request.onContainerRemoved).toHaveBeenCalledOnce();expect(await fs.readdir(path.join(root,".zb-db"))).toEqual([]);});
 it("rejects install and arbitrary migration command without starting Docker",async()=>{for(const override of [{step:"install" as const},{command:["node","evil.js"]}]){const {b,root}=await binding();await expect(executeBuildStep({...args(b),...override})).rejects.toThrow();expect(mock.options).toBeNull();expect(await fs.readdir(path.join(root,".zb-db"))).toEqual([]);}});
 it("denies another verification attempt and candidate before Docker",async()=>{for(const override of [{attemptId:"12345678-1234-4234-8234-123456789abd"},{snapshotSha256:"b".repeat(64)}]){const {b}=await binding();const request=args(b);await expect(executeBuildStep({...request,databaseMigrationBinding:{binding:b,scope:{...scope,...override}}})).rejects.toThrow();expect(mock.options).toBeNull();expect(b.isOpen()).toBe(false);}});
 it("rejects success after lease retirement and hides candidate output",async()=>{const {b}=await binding();mock.wait.mockImplementationOnce(async()=>{await b.close();return {StatusCode:0};});await expect(executeBuildStep(args(b))).rejects.toThrow("APP_DATABASE_MIGRATION_EXECUTION_FAILED");expect(mock.remove).toHaveBeenCalledOnce();});
 it("revokes transport even if container removal fails",async()=>{const {b,root}=await binding();mock.remove.mockRejectedValueOnce(new Error("fixture removal failure"));const request=args(b);await expect(executeBuildStep(request)).rejects.toThrow("fixture removal failure");expect(request.onContainerRemoved).not.toHaveBeenCalled();expect(await fs.readdir(path.join(root,".zb-db"))).toEqual([]);});
});

const sha=(value:string)=>createHash("sha256").update(value).digest("hex");
async function migrationFixture(version="7.8.0"){
 const secret="s".repeat(48);vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
 const packageJson=JSON.stringify({packageManager:"pnpm@10.33.0",scripts:{build:"vite build && tsc --noEmit"},devDependencies:{prisma:version}});
 const lockfile="lockfileVersion: '9.0'\n";
 const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[
  {path:"package.json",content:packageJson},{path:"pnpm-lock.yaml",content:lockfile},
  {path:"zoebuild-dependency-approval.json",content:sealProjectDependencies({projectId:scope.projectId,packageJson,lockfile,secret})},
  {path:"vite.config.ts",content:"export default {}"},{path:"tsconfig.json",content:"{}"},
  {path:"src/router.tsx",content:"export {}"},{path:"src/routes/__root.tsx",content:"export {}"},
  {path:"prisma.config.ts",content:"export default {}"},{path:"prisma/schema.prisma",content:'datasource db { provider = "postgresql" }'},
  {path:"prisma/migrations/20260101000000_initial/migration.sql",content:"CREATE TABLE fixture (id integer PRIMARY KEY);"},
 ]};
 const executionScope:StandaloneVerificationExecutionScope={...scope,snapshotSha256:sha(JSON.stringify({files:request.files,binaryFiles:[]}))};
 const root=await fs.realpath(await fs.mkdtemp(path.join(await fs.realpath("/tmp"),"zb-mig-")));roots.push(root);
 for(const file of request.files){const dst=path.join(root,file.path);await fs.mkdir(path.dirname(dst),{recursive:true});await fs.writeFile(dst,file.content);}
 const open=vi.fn(async(s:StandaloneVerificationExecutionScope)=>(await binding(s)).b);
 return {root,open,input:{request,scope:executionScope,workspaceDir:root,immutableImageId:`sha256:${"a".repeat(64)}`,runId:"12345678-1234-4234-8234-123456789abb",onContainerCreated:vi.fn(async(_id:string)=>{}),onContainerRemoved:vi.fn(async(_id:string)=>{}),openMigrationBinding:open}};
}
describe("candidate-bound migration-only Worker stage",()=>{
 it("verifies signed exact source then runs the existing executor and returns migration-only evidence",async()=>{
  const f=await migrationFixture();const receipt=await runStandaloneVerificationMigration(f.input);
  expect(receipt).toEqual({state:"migration-complete",attemptId:f.input.scope.attemptId,snapshotSha256:f.input.scope.snapshotSha256,sourceVersion:f.input.scope.sourceVersion,projectId:f.input.scope.projectId});
  expect(f.open).toHaveBeenCalledOnce();expect(mock.created).toHaveLength(2);
  expect(f.input.onContainerCreated).toHaveBeenCalledTimes(2);expect(f.input.onContainerRemoved).toHaveBeenCalledTimes(2);
  expect(f.input.onContainerRemoved).toHaveBeenNthCalledWith(1,"fixture-container-1");
  expect(f.input.onContainerRemoved).toHaveBeenNthCalledWith(2,"fixture-container-2");
  expect(f.input.onContainerRemoved.mock.invocationCallOrder[0]!).toBeLessThan(f.open.mock.invocationCallOrder[0]!);
  expect(f.open.mock.invocationCallOrder[0]!).toBeLessThan(f.input.onContainerCreated.mock.invocationCallOrder[1]!);
  const [check,migration]=mock.created;
  expect(check.Cmd).toEqual(trustedPrismaNativeToolCommand(f.input.request,"check"));
  expect(check.Image).toBe(f.input.immutableImageId);expect(migration.Image).toBe(check.Image);
  expect(check.HostConfig.NetworkMode).toBe("none");expect(check.HostConfig.Mounts).toBeUndefined();
  expect(check.Env.filter((e:string)=>/^(?:DATABASE_URL|DIRECT_URL|SHADOW_DATABASE_URL|PG[A-Z_]+)=/.test(e))).toEqual([]);
  expect(migration.Cmd).toEqual(STANDALONE_PRISMA_MIGRATION_COMMAND);
  expect(migration.HostConfig.Binds[0]).toBe(`${f.root}:/workspace:ro`);
  expect(migration.HostConfig.NetworkMode).toBe("none");expect(migration.HostConfig.LogConfig).toEqual({Type:"none",Config:{}});
  expect(migration.HostConfig.Mounts).toHaveLength(1);expect(migration.HostConfig.Mounts[0]).toMatchObject({Type:"bind",Target:"/run/zoe-app-db",ReadOnly:true});
  expect(migration.Env.filter((e:string)=>e.startsWith("DATABASE_URL="))).toHaveLength(1);
  expect(JSON.stringify(receipt)).not.toContain("DATABASE_URL");
 });
 it("rejects wrong digest, revision and unapproved manifest before binding",async()=>{
  const f=await migrationFixture();await expect(runStandaloneVerificationMigration({...f.input,scope:{...f.input.scope,snapshotSha256:"b".repeat(64)}})).rejects.toThrow();
  await expect(runStandaloneVerificationMigration({...f.input,scope:{...f.input.scope,sourceVersion:2}})).rejects.toThrow();
  vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET","z".repeat(48));await expect(runStandaloneVerificationMigration(f.input)).rejects.toThrow();expect(f.open).not.toHaveBeenCalled();expect(mock.options).toBeNull();
 });
 it("denies tampered or undeclared migrations and symlinked schema inputs",async()=>{
  const f=await migrationFixture();const sql=f.input.request.files.find(x=>x.path.endsWith("migration.sql"))!;const filename=path.join(f.root,sql.path);
  await fs.writeFile(filename,"SELECT 1;");await expect(runStandaloneVerificationMigration(f.input)).rejects.toThrow();await fs.writeFile(filename,sql.content);
  const extra=path.join(path.dirname(filename),"unexpected.sql");await fs.writeFile(extra,"SELECT 1;");await expect(runStandaloneVerificationMigration(f.input)).rejects.toThrow();await fs.unlink(extra);
  const schema=path.join(f.root,"prisma/schema.prisma");await fs.rename(schema,schema+".copy");await fs.symlink(schema+".copy",schema);await expect(runStandaloneVerificationMigration(f.input)).rejects.toThrow();
  expect(f.open).not.toHaveBeenCalled();expect(mock.options).toBeNull();
 });
 it("does not return evidence when migration execution fails",async()=>{
  const f=await migrationFixture();mock.wait.mockResolvedValueOnce({StatusCode:0}).mockResolvedValueOnce({StatusCode:1});
  await expect(runStandaloneVerificationMigration(f.input)).rejects.toThrow("APP_DATABASE_MIGRATION_EXECUTION_FAILED");
  expect(f.open).toHaveBeenCalledOnce();expect(mock.created).toHaveLength(2);
  expect(mock.created[1].Cmd).toEqual(STANDALONE_PRISMA_MIGRATION_COMMAND);
  expect(f.input.onContainerRemoved).toHaveBeenCalledTimes(2);
 });
 it("rejects a signed unsupported Prisma version without opening credentials or a container",async()=>{
  const f=await migrationFixture("7.0.0");
  await expect(runStandaloneVerificationMigration(f.input)).rejects.toThrow("APP_DATABASE_NATIVE_TOOL_VERSION_UNSUPPORTED");
  expect(f.open).not.toHaveBeenCalled();expect(mock.created).toHaveLength(0);
 });
 it("does not open migration credentials if the offline engine check fails",async()=>{
  const f=await migrationFixture();mock.wait.mockResolvedValueOnce({StatusCode:1});
  await expect(runStandaloneVerificationMigration(f.input)).rejects.toThrow("APP_DATABASE_NATIVE_TOOL_NOT_READY");
  expect(f.open).not.toHaveBeenCalled();expect(mock.created).toHaveLength(1);
  expect(mock.created[0].Cmd).toEqual(trustedPrismaNativeToolCommand(f.input.request,"check"));
  expect(f.input.onContainerRemoved).toHaveBeenCalledOnce();
 });
 it("does not open migration credentials if offline engine container cleanup is unconfirmed",async()=>{
  const f=await migrationFixture();mock.remove.mockRejectedValueOnce(new Error("fixture removal failure"));
  await expect(runStandaloneVerificationMigration(f.input)).rejects.toThrow("APP_DATABASE_NATIVE_TOOL_NOT_READY");
  expect(f.open).not.toHaveBeenCalled();expect(mock.created).toHaveLength(1);
  expect(f.input.onContainerRemoved).not.toHaveBeenCalled();
 });
});
