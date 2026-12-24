import { describe, expect, it } from "vitest";
import type { ProjectSpecification } from "@zoeskoul/build-contracts";
import { TANSTACK_START_STACK_V1 } from "@zoeskoul/build-registry";
import { TANSTACK_START_TEMPLATE_V1 } from "@zoeskoul/build-template-registry";
import { materializeBuildProject } from "@zoeskoul/build-materializer";
import { prepareBuildArtifactPlan, prepareRegisteredBuildArtifactPlan, createRegisteredProductionBuildJob, prepareMissingTanstackHealthRoute, BuildPreparationError } from "./index";

const specification: ProjectSpecification = {
  version: 1,
  name: "TanStack trial",
  projectType: "fullstack-app",
  targets: ["web"],
  requirements: { backend: true, database: false, auth: false, storage: false, payments: false, email: false, commerce: false },
  pages: ["home", "about"],
  stackId: "tanstack-start-v1",
  deployment: { preference: "managed-runtime" },
};

function fresh() {
  return materializeBuildProject({ specification, stack: TANSTACK_START_STACK_V1,
    template: TANSTACK_START_TEMPLATE_V1, createdAt: 1000 });
}

describe("TanStack Start staged full-stack preparation", () => {
  it("materializes a deterministic, server-capable app with a shared layout", () => {
    const first = fresh();
    expect(fresh()).toEqual(first);
    expect(first.entryPath).toBe("src/router.tsx");
    const source = new Map(first.workspace.nodes.filter(node => node.kind === "file").map(node => [node.id, node.content]));
    expect(source.has("index.html")).toBe(false);
    expect(source.get("src/routes/__root.tsx")).toContain("HeadContent");
    expect(source.get("src/routes/api.health.ts")).toContain("handlers:");
    expect(source.get("src/functions/siteInfo.functions.ts")).toContain("createServerFn");
    expect(source.get("src/layouts/SiteLayout.tsx")).toContain("<SiteHeader />");
  });

  it("prepares a Worker bundle, never a static artifact", () => {
    const result = prepareBuildArtifactPlan({ specification, stack: TANSTACK_START_STACK_V1,
      template: TANSTACK_START_TEMPLATE_V1, workspace: fresh().workspace,
      buildProjectId: "trial_1", sourceVersion: 1 });
    expect(result.artifact).toEqual({ type: "node-server-bundle", outputPath: "dist/server",
      assetsPath: "dist/client", entrypoint: "server.js" });
    expect(result.deploymentAdapterId).toBe("zoebuild-node-server-v1");
    expect(result.dependencyLock.state).toBe("bootstrap-required");
    expect(result.buildReady).toBe(false);
  });

  it("rejects forged artifact metadata even with the trusted template", () => {
    const stack = { ...TANSTACK_START_STACK_V1, artifact: {
      ...TANSTACK_START_STACK_V1.artifact, assetsPath: "../../platform-secrets",
    }} as never;
    expect(() => prepareBuildArtifactPlan({ specification, stack,
      template: TANSTACK_START_TEMPLATE_V1, workspace: fresh().workspace,
      sourceVersion: 1 })).toThrow(BuildPreparationError);
  });

  it("allows canonical registered preparation but requires a sealed lock for live execution", () => {
    const workspace = fresh().workspace;
    expect(() => prepareRegisteredBuildArtifactPlan({ specification,
      workspace, sourceVersion: 1 })).not.toThrow();
    expect(() => createRegisteredProductionBuildJob({ buildProjectId: "trial_1",
      specification, workspace, sourceVersion: 1 })).toThrow(BuildPreparationError);
  });
});


describe("canonical missing health route restoration",()=>{
  const canonical=()=>fresh().workspace;
  const missing=()=>{const w=canonical();return {...w,nodes:w.nodes.filter(n=>n.id!=="src/routes/api.health.ts")};};
  it("adds exactly the canonical template bytes without altering unrelated nodes or editor view",()=>{
    const w=missing(), before=structuredClone(w);
    const repaired=prepareMissingTanstackHealthRoute(w,"repair-id",2000)!;
    expect(repaired.nodes.slice(0,-1)).toEqual(w.nodes);
    expect(repaired.nodes.at(-1)).toMatchObject({id:"repair-id",name:"api.health.ts",parentId:"src/routes",content:TANSTACK_START_TEMPLATE_V1.files.find(f=>f.path==="src/routes/api.health.ts")!.content});
    expect({...repaired,nodes:w.nodes}).toEqual(w);
    expect(w).toEqual(before);
    expect(prepareMissingTanstackHealthRoute(repaired,"second",3000)).toBeNull();
  });
  it("never overwrites an existing route or conflicting folder",()=>{
    const w=canonical();
    expect(prepareMissingTanstackHealthRoute(w,"repair-id",2000)).toBeNull();
    const altered={...w,nodes:w.nodes.map(n=>n.id==="src/routes/api.health.ts"?{...n,name:"api.health.tsx"}:n)};
    expect(prepareMissingTanstackHealthRoute(altered,"repair-id",2000)).toBeNull();
    const base=missing();
    const folder={...base,nodes:[...base.nodes,{id:"occupied",kind:"folder" as const,name:"api.health.ts",parentId:"src/routes",createdAt:1,updatedAt:1}]};
    expect(prepareMissingTanstackHealthRoute(folder,"repair-id",2000)).toBeNull();
  });
  it("refuses alternate health handlers and invalid repair identity",()=>{
    const w=missing();
    const alternate={...w,nodes:w.nodes.map(n=>n.id==="src/routes/index.tsx"&&n.kind==="file"?{...n,content:n.content+"\n// /api/health"}:n)};
    expect(prepareMissingTanstackHealthRoute(alternate,"repair-id",2000)).toBeNull();
    expect(prepareMissingTanstackHealthRoute(w,"src/routes",2000)).toBeNull();
    expect(prepareMissingTanstackHealthRoute(w,"repair-id",0)).toBeNull();
  });
});
