import { describe, expect, it } from "vitest";
import { BuildPreparationError, prepareRegisteredBuildArtifactPlan, createRegisteredDependencyLockBootstrapJob, registeredStarterBootstrapFiles, registeredFullStackLock, canonicalRegisteredFullStackManifest, REGISTERED_FULLSTACK_MANIFEST, REGISTERED_FULLSTACK_LOCK } from "./index";
import { fresh, withLock, specification, projectId } from "./tanstackTestFixtures";

describe("canonical TanStack artifact preparation",()=>{
  it("prepares dependency bootstrap without an unsigned build",()=>{
    const plan=prepareRegisteredBuildArtifactPlan({buildProjectId:projectId,
      specification,workspace:fresh(),sourceVersion:1});
    expect(plan).toMatchObject({stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
      deploymentAdapterId:"zoebuild-node-server-v1",buildReady:false,
      dependencyLock:{state:"bootstrap-required",manager:"pnpm",path:"pnpm-lock.yaml"},
      artifact:{type:"node-server-bundle",outputPath:"dist/server",assetsPath:"dist/client",entrypoint:"server.js"}});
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
    for (const path of ["package.json", "vite.config.ts", "tsconfig.json"]) {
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

it("registers the exact full-stack profile without admitting other resolver inputs",()=>{
  const request=createRegisteredDependencyLockBootstrapJob({buildProjectId:projectId,specification,workspace:fresh(),sourceVersion:1});
  const files=[...request.files.map(f=>f.path==="package.json"?{...f,content:REGISTERED_FULLSTACK_MANIFEST}:f),{path:"prisma.config.ts",content:"private config"},{path:"prisma/schema.prisma",content:"private schema"}];
  const selected=registeredStarterBootstrapFiles({...request,files});
  expect(selected).toEqual([{path:"package.json",content:REGISTERED_FULLSTACK_MANIFEST}]);expect(registeredFullStackLock(selected!)).toBe(REGISTERED_FULLSTACK_LOCK);
  expect(registeredFullStackLock([{path:"package.json",content:REGISTERED_FULLSTACK_MANIFEST+"\n"}])).toBeNull();
  expect(registeredFullStackLock([...selected!,{path:"src/x.ts",content:"private"}])).toBeNull();
});

it("normalizes formatting and key ordering without normalizing different dependencies or controls",()=>{
 const manifest=JSON.parse(REGISTERED_FULLSTACK_MANIFEST);
 expect(canonicalRegisteredFullStackManifest(JSON.stringify(Object.fromEntries(Object.entries(manifest).reverse())))).toBe(REGISTERED_FULLSTACK_MANIFEST);
 for(const changed of [{...manifest,private:false},{...manifest,scripts:{...manifest.scripts,postinstall:"unexpected"}},{...manifest,dependencies:{...manifest.dependencies,extra:"1.0.0"}},{...manifest,devDependencies:{...manifest.devDependencies,prisma:"7.8.1"}}])
  expect(canonicalRegisteredFullStackManifest(JSON.stringify(changed))).toBeNull();
});
