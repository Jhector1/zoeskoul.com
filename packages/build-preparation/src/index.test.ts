import { describe, expect, it } from "vitest";
import { BuildPreparationError, prepareRegisteredBuildArtifactPlan, createRegisteredDependencyLockBootstrapJob, registeredStarterBootstrapFiles } from "./index";
import { fresh, withLock, specification, projectId } from "./tanstackTestFixtures";

describe("canonical TanStack artifact preparation",()=>{
  it("prepares dependency bootstrap without an unsigned build",()=>{
    const plan=prepareRegisteredBuildArtifactPlan({buildProjectId:projectId,
      specification,workspace:fresh(),sourceVersion:1});
    expect(plan).toMatchObject({stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
      deploymentAdapterId:"cloudflare-workers-v1",buildReady:false,
      dependencyLock:{state:"bootstrap-required",manager:"pnpm",path:"pnpm-lock.yaml"},
      artifact:{type:"worker-bundle",outputPath:"dist/server",assetsPath:"dist/client",entrypoint:"index.js"}});
  });
  it("detects a present lock but leaves execution approval to the signed request gate",()=>{
    const plan=prepareRegisteredBuildArtifactPlan({buildProjectId:projectId,
      specification,workspace:withLock(),sourceVersion:2});
    expect(plan.dependencyLock.state).toBe("present");
    expect(plan.buildReady).toBe(true);
  });
  it("rejects retired stack registrations and empty locks",()=>{
    expect(()=>prepareRegisteredBuildArtifactPlan({buildProjectId:projectId,
      specification:{...specification,stackId:"react-vite-v1"},workspace:fresh(),sourceVersion:1}))
      .toThrow(BuildPreparationError);
    expect(()=>prepareRegisteredBuildArtifactPlan({buildProjectId:projectId,
      specification,workspace:withLock(fresh(),"   "),sourceVersion:2})).toThrow(BuildPreparationError);
  });
});


describe("FAST14B1 registered public starter lock input", () => {
  const job = () => createRegisteredDependencyLockBootstrapJob({buildProjectId:projectId,
    specification, workspace:fresh(), sourceVersion:1});
  it("accepts a real materialized starter, excludes all personalized source", () => {
    const request = job();
    const selected = registeredStarterBootstrapFiles(request);
    expect(selected).toEqual([request.files.find(file => file.path === "package.json")]);
    const changed = request.files.map(file => file.path.startsWith("src/")
      ? {...file, content:"private source must never enter shared bootstrap"} : file);
    expect(registeredStarterBootstrapFiles({...request, files:changed})).toEqual(selected);
  });
  it("rejects a changed manifest, root configuration and other template", () => {
    const request = job();
    for (const path of ["package.json", "vite.config.ts", "wrangler.jsonc", "tsconfig.json"]) {
      expect(registeredStarterBootstrapFiles({...request, files:request.files.map(file =>
        file.path === path ? {...file, content:file.content+"\n"} : file)})).toBeNull();
    }
    expect(registeredStarterBootstrapFiles({...request, templateId:"other"})).toBeNull();
    expect(registeredStarterBootstrapFiles({...request, stackId:"other"})).toBeNull();
  });
  it.each([".npmrc", "pnpm-lock.yaml", "custom.json", "src/.pnpmfile.cjs",
    "src/package.json", "public/../.npmrc", "src/node_modules/a.js", "PACKAGE.JSON"])(
    "keeps %s out of public artifact reuse", path => {
      const request = job();
      expect(registeredStarterBootstrapFiles({...request, files:[...request.files,{path,content:"x"}]})).toBeNull();
    });
  it("rejects missing and duplicate manifests", () => {
    const request = job();
    expect(registeredStarterBootstrapFiles({...request,files:request.files.filter(file=>file.path!=="package.json")})).toBeNull();
    expect(registeredStarterBootstrapFiles({...request,files:[...request.files,request.files[0]!]})).toBeNull();
  });
});
