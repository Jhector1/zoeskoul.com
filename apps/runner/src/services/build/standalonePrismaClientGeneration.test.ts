import {describe,it,expect,vi} from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {standalonePrismaClientCommands,verifyStandalonePrismaGenerationSource,runStandalonePrismaClientGeneration,standaloneGeneratedClientKey,STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND} from "./standalonePrismaClientGeneration.js";
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"test",sourceVersion:1,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:'{"dependencies":{"@prisma/client":"7.8.0"},"devDependencies":{"prisma":"7.8.0"}}'},{path:"prisma.config.ts",content:"fixture"},{path:"prisma/schema.prisma",content:"fixture"}]};
describe("private offline Prisma client generation",()=>{
 it("requires reviewed CLI/client identities and reserves the output path",()=>{
  expect(standalonePrismaClientCommands(request)?.at(-1)).toEqual(STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND);
  expect(()=>standalonePrismaClientCommands({...request,files:[...request.files,{path:"src/generated/prisma/client.ts",content:"forged"}]})).toThrow();
  expect(standalonePrismaClientCommands({...request,files:[{path:"package.json",content:"{}"}]})).toBeNull();
 });
 it("requires unchanged source, real generated output and no symlinks",async()=>{
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"zoe-client-test-")));
  try{
   for(const f of request.files){const p=path.join(dir,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,f.content);}
   await verifyStandalonePrismaGenerationSource(request,dir,false);
   await expect(verifyStandalonePrismaGenerationSource(request,dir,true)).rejects.toThrow();
   const output=path.join(dir,"src/generated/prisma");await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,"client.ts"),"export {};");
   await verifyStandalonePrismaGenerationSource(request,dir,true);
   await fs.symlink("client.ts",path.join(output,"other.ts"));await expect(verifyStandalonePrismaGenerationSource(request,dir,true)).rejects.toThrow();await fs.unlink(path.join(output,"other.ts"));
   await fs.writeFile(path.join(dir,"prisma.config.ts"),"changed");await expect(verifyStandalonePrismaGenerationSource(request,dir,true)).rejects.toThrow();
  }finally{await fs.rm(dir,{recursive:true,force:true});}
 });
});

describe("shared standalone client preparation",()=>{
 it("does not dispatch for projects without Prisma",async()=>{
  const execute=vi.fn(async (_command:readonly string[])=>{});
  await runStandalonePrismaClientGeneration({...request,files:[{path:"package.json",content:"{}"}]},"unused",execute);
  expect(execute).not.toHaveBeenCalled();
 });
 it("executes native check then generation and rejects existing output before dispatch",async()=>{
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"zoe-client-shared-")));
  try{
   for(const f of request.files){const p=path.join(dir,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,f.content);}
   const execute=vi.fn(async(command:readonly string[])=>{
    if(command===STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND){const output=path.join(dir,"src/generated/prisma");await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,"client.ts"),"export {};");}
   });
   await runStandalonePrismaClientGeneration(request,dir,execute);
   expect(execute.mock.calls.map(([command])=>command)).toEqual(standalonePrismaClientCommands(request));
   execute.mockClear();
   await expect(runStandalonePrismaClientGeneration(request,dir,execute)).rejects.toThrow("APP_DATABASE_CLIENT_GENERATION_DENIED");
   expect(execute).not.toHaveBeenCalled();
  }finally{await fs.rm(dir,{recursive:true,force:true});}
 });
 it("rejects missing generated output and changed saved source",async()=>{
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"zoe-client-shared-")));
  try{
   for(const f of request.files){const p=path.join(dir,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,f.content);}
   await expect(runStandalonePrismaClientGeneration(request,dir,async()=>{})).rejects.toThrow();
   await expect(runStandalonePrismaClientGeneration(request,dir,async command=>{
    if(command===STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND){const output=path.join(dir,"src/generated/prisma");await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,"client.ts"),"export {};");await fs.writeFile(path.join(dir,"prisma.config.ts"),"modified");}
   })).rejects.toThrow("APP_DATABASE_CLIENT_GENERATION_DENIED");
  }finally{await fs.rm(dir,{recursive:true,force:true});}
 });
});

// Real filesystem, mocked capacity policy and sandbox execution only. The
// caller still uses the exact same verified dependency lease on restoration.
vi.mock("../../lib/env.js",()=>({env:{workspaceRoot:"/fixture"}}));
vi.mock("../execution/sandboxProfile.js",()=>({resolveSandboxProfile:()=>({image:"fixture"})}));
vi.mock("../workspace/workspacePolicy.js",()=>({reserveWorkspaceRootCapacity:async()=>()=>{},assertWorkspaceUnderQuota:async()=>{}}));
vi.mock("../workspace/workspaceFilesystemPolicy.js",async()=>{const fs=await import("node:fs/promises");return {ensureManagedWorkspaceDirectory:async(p:string)=>{await fs.mkdir(p,{recursive:true});},workspaceFileMode:()=>0o600,workspaceRuntimeEnvironment:()=>[]};});
const canonical:ProductionBuildJobRequestV1={...request,buildProjectId:"prisma-reuse-fixture",files:request.files.map(f=>f.path==="prisma.config.ts"?{...f,content:'import { defineConfig, env } from "prisma/config"; export default defineConfig({schema:"prisma/schema.prisma",migrations:{path:"prisma/migrations"},datasource:{url:env("DATABASE_URL")}});'}:f.path==="prisma/schema.prisma"?{...f,content:'generator client { provider = "prisma-client" output = "../src/generated/prisma" }\ndatasource db { provider = "postgresql" }'}:f)};
const scope={ownerKey:"u:"+"a".repeat(64),imageId:"sha256:"+"b".repeat(64),lease:{nodeModulesDir:"/verified",verifiedLayerIdentity:"c".repeat(64),release:()=>{}}};
async function clientFixture(r:ProductionBuildJobRequestV1=canonical){const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"zoe-exact-client-")));for(const f of r.files){const p=path.join(dir,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,f.content);}return dir;}
async function writeClient(dir:string,command:readonly string[]){if(command===STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND){const output=path.join(dir,"src/generated/prisma");await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,"client.ts"),"export const exact = 1;");}}
describe("GEN12K3 exact generated client reuse",()=>{
 it("uses one retained output across fresh private workspaces, never across identities",async()=>{
  const r={...canonical,buildProjectId:"prisma-reuse-positive"};const a=await clientFixture(r),b=await clientFixture(r),c=await clientFixture(r);try{
   const execute=vi.fn(async(command:readonly string[])=>writeClient(a,command));await runStandalonePrismaClientGeneration(r,a,execute,scope);expect(execute).toHaveBeenCalledTimes(2);
   const forbidden=vi.fn(async()=>{throw Error("unexpected generation");});await runStandalonePrismaClientGeneration(r,b,forbidden,scope);await runStandalonePrismaClientGeneration(r,c,forbidden,scope);expect(forbidden).not.toHaveBeenCalled();expect(await fs.readFile(path.join(c,"src/generated/prisma/client.ts"),"utf8")).toBe("export const exact = 1;");
   await expect(runStandalonePrismaClientGeneration(r,c,forbidden,scope)).rejects.toThrow("APP_DATABASE_CLIENT_GENERATION_DENIED");
  }finally{await Promise.all([a,b,c].map(dir=>fs.rm(dir,{recursive:true,force:true})));}
 });
 it("keys the full source, revision, owner, image and verified layer and excludes custom config",()=>{
  const cmds=standalonePrismaClientCommands(canonical)!;const key=standaloneGeneratedClientKey(canonical,scope,cmds);expect(key).toMatch(/^[a-f0-9]{64}$/);
  for(const r of [{...canonical,buildProjectId:"another"},{...canonical,sourceVersion:2},{...canonical,files:[...canonical.files,{path:"src/changed.ts",content:"export {}"}]}])expect(standaloneGeneratedClientKey(r,scope,cmds)).not.toBe(key);
  for(const s of [{...scope,ownerKey:"u:"+"d".repeat(64)},{...scope,imageId:"sha256:"+"d".repeat(64)},{...scope,lease:{...scope.lease,verifiedLayerIdentity:"d".repeat(64)}}])expect(standaloneGeneratedClientKey(canonical,s,cmds)).not.toBe(key);
  expect(standaloneGeneratedClientKey(canonical,undefined,cmds)).toBeNull();expect(standaloneGeneratedClientKey(canonical,{...scope,lease:{...scope.lease,verifiedLayerIdentity:undefined}},cmds)).toBeNull();
  const custom={...canonical,files:canonical.files.map(f=>f.path==="prisma.config.ts"?{...f,content:f.content+"\nconsole.log('custom');"}:f)};expect(standaloneGeneratedClientKey(custom,scope,cmds)).toBeNull();
 });
 it("does not retain unexpected extra output, or output from a failed executor",async()=>{
  for(const fail of [false,true]){const r={...canonical,buildProjectId:"prisma-reuse-negative-"+fail};const a=await clientFixture(r),b=await clientFixture(r);try{
   const first=runStandalonePrismaClientGeneration(r,a,async command=>{await writeClient(a,command);if(command===STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND){if(fail)throw Error("cleanup failed");await fs.writeFile(path.join(a,"unexpected.txt"),"not retained");}},scope);
   if(fail)await expect(first).rejects.toThrow("cleanup failed");else await first;
   const second=vi.fn(async(command:readonly string[])=>writeClient(b,command));await runStandalonePrismaClientGeneration(r,b,second,scope);expect(second).toHaveBeenCalledTimes(2);
  }finally{await Promise.all([a,b].map(dir=>fs.rm(dir,{recursive:true,force:true})));}}
 });
});
