import {describe,expect,it} from "vitest";
import {bootstrapLockCacheKey,privateBootstrapResolverFiles,resolveBootstrapLockOnce} from "./dependencyLockBootstrapCache.js";
import {standaloneCompiledCandidateKey,collectStandaloneCompiledCandidate,rememberStandaloneCompiledCandidate,takeStandaloneCompiledCandidate,restoreStandaloneCompiledCandidate} from "./standaloneCompiledCandidateCache.js";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {vi} from "vitest";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
vi.mock("../../lib/env.js",()=>({env:{workspaceRoot:"/fixture"}}));
vi.mock("../workspace/workspacePolicy.js",()=>({reserveWorkspaceRootCapacity:async()=>()=>{},assertWorkspaceUnderQuota:async()=>{}}));
vi.mock("../workspace/workspaceFilesystemPolicy.js",async()=>{const fs=await import("node:fs/promises");return {ensureManagedWorkspaceDirectory:async(p:string)=>{await fs.mkdir(p,{recursive:true});},workspaceFileMode:()=>0o600};});
const manifest={path:"package.json",content:'{"packageManager":"pnpm@10.33.0","dependencies":{"react":"19.2.3"}}'};
const rootFiles=[manifest,{path:"src/routes/index.tsx",content:"export const x=1"}];
const base={projectId:"test-project",command:["pnpm","install","--lockfile-only","--ignore-scripts"],image:"sha256:"+"a".repeat(64),resolverPolicy:"trusted-v2"};
const lockKey=(files:typeof rootFiles)=>bootstrapLockCacheKey({...base,files:privateBootstrapResolverFiles(files)});
const scope={ownerKey:"u:"+"a".repeat(64),projectId:"test-project",sourceVersion:2,snapshotSha256:"b".repeat(64),layerKey:"c".repeat(64),layerIdentity:"d".repeat(64),imageId:base.image,compilerPolicy:"e".repeat(64)};
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:scope.projectId,sourceVersion:2,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:rootFiles};
async function fixture(){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"zoe-compiled-")));const source=path.join(root,"src");await fs.mkdir(path.join(source,"routes"),{recursive:true});for(const f of rootFiles)await fs.writeFile(path.join(root,f.path),f.content);return root;}
async function compiled(root:string){for(const [p,content] of [["dist/server/server.js","export default {fetch(){}}"],["dist/client/assets/app.js","console.log('hi')"],["src/generated/prisma/client.ts","export const client=1"],["src/routeTree.gen.ts","export const routeTree=1"]]){const absolute=path.join(root,p!);await fs.mkdir(path.dirname(absolute),{recursive:true});await fs.writeFile(absolute,content!);}}
describe("GEN12G2 exact resolver and compiled candidate acceleration",()=>{
 it("does not rerun registry resolution after an application-only repair",async()=>{
  const changed=[manifest,{path:"src/routes/index.tsx",content:"export const x=2"}];
  expect(privateBootstrapResolverFiles(changed)).toEqual([manifest]);expect(lockKey(changed)).toBe(lockKey(rootFiles));
  const resolve=vi.fn(async()=>"lockfileVersion: '9.0'\n");await resolveBootstrapLockOnce(lockKey(rootFiles),resolve);expect((await resolveBootstrapLockOnce(lockKey(changed),resolve)).mode).toBe("hit");expect(resolve).toHaveBeenCalledOnce();
  expect(lockKey([{...manifest,content:manifest.content+" "}])).not.toBe(lockKey(rootFiles));
  expect(bootstrapLockCacheKey({...base,files:[manifest],projectId:"different"})).not.toBe(lockKey(rootFiles));
  expect(bootstrapLockCacheKey({...base,files:[manifest],resolverPolicy:"changed"})).not.toBe(lockKey(rootFiles));
  expect(()=>privateBootstrapResolverFiles([manifest,manifest])).toThrow();expect(()=>privateBootstrapResolverFiles([])).toThrow();
 });
 it("binds reuse to every source/owner/layer/image/compiler identity field",()=>{
  const key=standaloneCompiledCandidateKey(scope);expect(key).toMatch(/^[a-f0-9]{64}$/);
  for(const [k,value] of Object.entries({...scope,ownerKey:"u:"+"f".repeat(64),projectId:"other",sourceVersion:3,snapshotSha256:"f".repeat(64),layerKey:"f".repeat(64),layerIdentity:"f".repeat(64),imageId:"sha256:"+"f".repeat(64),compilerPolicy:"f".repeat(64)}))expect(standaloneCompiledCandidateKey({...scope,[k]:value})).not.toBe(key);
 });
 it("restores the exact compiler output into a fresh workspace once",async()=>{
  const a=await fixture(),b=await fixture();try{await compiled(a);const candidate=await collectStandaloneCompiledCandidate(request,a);expect(candidate).not.toBeNull();const key=standaloneCompiledCandidateKey(scope)!;
    rememberStandaloneCompiledCandidate(key,candidate!,100);const hit=takeStandaloneCompiledCandidate(key,101);expect(hit).not.toBeNull();expect(takeStandaloneCompiledCandidate(key,101)).toBeNull();
    expect((await restoreStandaloneCompiledCandidate(hit!,b)).sha256).toBe(candidate!.artifactSha256);
    expect(await fs.readFile(path.join(b,"src/generated/prisma/client.ts"),"utf8")).toBe("export const client=1");
    await expect(restoreStandaloneCompiledCandidate(hit!,b)).rejects.toThrow();
    rememberStandaloneCompiledCandidate(key,candidate!,100);expect(takeStandaloneCompiledCandidate(key,100+10*60_000)).toBeNull();
  }finally{await Promise.all([a,b].map(root=>fs.rm(root,{recursive:true,force:true})));}
 });
 it("rejects authored changes, unexpected output and symlinks",async()=>{
  const root=await fixture();try{await compiled(root);await fs.writeFile(path.join(root,"src/routes/index.tsx"),"mutated");expect(await collectStandaloneCompiledCandidate(request,root)).toBeNull();await fs.writeFile(path.join(root,"src/routes/index.tsx"),rootFiles[1]!.content);
    await fs.writeFile(path.join(root,"extra.txt"),"unexpected");expect(await collectStandaloneCompiledCandidate(request,root)).toBeNull();await fs.unlink(path.join(root,"extra.txt"));
    await fs.symlink(path.join(root,"package.json"),path.join(root,"dist/server/link.js"));expect(await collectStandaloneCompiledCandidate(request,root)).toBeNull();
  }finally{await fs.rm(root,{recursive:true,force:true});}
 });
 it("retains canonical outputs despite cold private pnpm/XDG scratch, without copying scratch",async()=>{
  const a=await fixture(),b=await fixture();try{await compiled(a);
   await fs.mkdir(path.join(a,".zoebuild-runtime/pnpm-store"),{recursive:true});
   await fs.writeFile(path.join(a,".zoebuild-runtime/pnpm-store/cache.bin"),"private scratch");
   await fs.mkdir(path.join(a,".zoebuild-runtime/cache"));
   await fs.symlink(path.join(a,"package.json"),path.join(a,".zoebuild-runtime/cache/link"));
   const reject=vi.fn();const candidate=await collectStandaloneCompiledCandidate(request,a,reject);expect(candidate).not.toBeNull();expect(reject).not.toHaveBeenCalled();
   expect(candidate!.files.every(file=>!file.relative.startsWith(".zoebuild-runtime"))).toBe(true);
   await restoreStandaloneCompiledCandidate(candidate!,b);await expect(fs.lstat(path.join(b,".zoebuild-runtime"))).rejects.toMatchObject({code:"ENOENT"});
  }finally{await Promise.all([a,b].map(dir=>fs.rm(dir,{recursive:true,force:true})));}
 });
 it("denies authored scratch overlap, a substituted scratch root, and unrelated output with bounded diagnostics",async()=>{
  const a=await fixture();try{await compiled(a);const reject=vi.fn();
   await fs.mkdir(path.join(a,".zoebuild-runtime"));await fs.writeFile(path.join(a,".zoebuild-runtime/cache.txt"),"user-authored");
   expect(await collectStandaloneCompiledCandidate({...request,files:[...request.files,{path:".zoebuild-runtime/cache.txt",content:"user-authored"}]},a,reject)).toBeNull();expect(reject).toHaveBeenLastCalledWith("authored-path");
   await fs.rm(path.join(a,".zoebuild-runtime"),{recursive:true});await fs.symlink(path.join(a,"src"),path.join(a,".zoebuild-runtime"));
   expect(await collectStandaloneCompiledCandidate(request,a,reject)).toBeNull();expect(reject).toHaveBeenLastCalledWith("scratch-boundary");
   await fs.unlink(path.join(a,".zoebuild-runtime"));await fs.writeFile(path.join(a,"extra.txt"),"unexpected");
   expect(await collectStandaloneCompiledCandidate(request,a,reject)).toBeNull();expect(reject).toHaveBeenLastCalledWith("unexpected-output");
   await fs.unlink(path.join(a,"extra.txt"));await fs.writeFile(path.join(a,"src/routes/index.tsx"),"export const x=2");
   expect(await collectStandaloneCompiledCandidate(request,a,reject)).toBeNull();expect(reject).toHaveBeenLastCalledWith("source-modified");
  }finally{await fs.rm(a,{recursive:true,force:true});}
 });
});
