import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkspace, completeRegisteredStarterWorkspace } from "./createWorkspace.js";

const roots:string[]=[];
const deps=[{path:"package.json",content:'{"private":true}'},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'\n"}];
const source=[...deps,{path:"src/index.ts",content:"private project source"}];
async function setup(){
  const workspaceDir=await createWorkspace(deps);roots.push(workspaceDir);
  await fs.mkdir(path.join(workspaceDir,"node_modules"));
  await fs.writeFile(path.join(workspaceDir,"node_modules","test.js"),"export default 1;");
  return {workspaceDir,files:source,trustedFiles:deps};
}
afterEach(async()=>{for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});});
describe("FAST14B2 dependency-only workspace completion",()=>{
  it("publishes before source and retains private install when the callback skips publication",async()=>{
    const input=await setup();
    const beforeSource=vi.fn(async()=>{
      await expect(fs.lstat(path.join(input.workspaceDir,"src"))).rejects.toMatchObject({code:"ENOENT"});
      expect(await fs.readFile(path.join(input.workspaceDir,"node_modules","test.js"),"utf8")).toBe("export default 1;");
    });
    await completeRegisteredStarterWorkspace({...input,beforeSource});
    expect(beforeSource).toHaveBeenCalledOnce();
    expect(await fs.readFile(path.join(input.workspaceDir,"src/index.ts"),"utf8")).toBe("private project source");
    expect(await fs.readFile(path.join(input.workspaceDir,"node_modules/test.js"),"utf8")).toBe("export default 1;");
  });
  it("rejects rewritten lock before publication",async()=>{
    const input=await setup();await fs.appendFile(path.join(input.workspaceDir,"pnpm-lock.yaml"),"changed");
    const beforeSource=vi.fn(async()=>{});
    await expect(completeRegisteredStarterWorkspace({...input,beforeSource})).rejects.toThrow();
    expect(beforeSource).not.toHaveBeenCalled();
  });
  it("rejects a preexisting source symlink before publication",async()=>{
    const input=await setup();await fs.symlink("node_modules",path.join(input.workspaceDir,"src"));
    const beforeSource=vi.fn(async()=>{});
    await expect(completeRegisteredStarterWorkspace({...input,beforeSource})).rejects.toThrow();
    expect(beforeSource).not.toHaveBeenCalled();
  });
  it("rejects unexpected preexisting project files before publication",async()=>{
    const input=await setup();await fs.writeFile(path.join(input.workspaceDir,"private.txt"),"not registry data");
    const beforeSource=vi.fn(async()=>{});
    await expect(completeRegisteredStarterWorkspace({...input,beforeSource})).rejects.toThrow();
    expect(beforeSource).not.toHaveBeenCalled();
  });
});

it("materializes private source on a verified mount hit without a local dependency tree",async()=>{
  const workspaceDir=await createWorkspace(deps);roots.push(workspaceDir);
  const beforeSource=vi.fn(async()=>{});
  await completeRegisteredStarterWorkspace({workspaceDir,files:source,trustedFiles:deps,beforeSource,mountedDependencies:true});
  expect(await fs.readFile(path.join(workspaceDir,"src/index.ts"),"utf8")).toBe("private project source");
  await expect(fs.lstat(path.join(workspaceDir,"node_modules"))).rejects.toMatchObject({code:"ENOENT"});
});
it("rejects a local tree masquerading as a verified mount hit",async()=>{
  const input=await setup();const beforeSource=vi.fn(async()=>{});
  await expect(completeRegisteredStarterWorkspace({...input,beforeSource,mountedDependencies:true})).rejects.toThrow();expect(beforeSource).not.toHaveBeenCalled();
});
