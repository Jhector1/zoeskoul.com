import { describe, expect, it } from "vitest";
import { assertTanstackWorkerBuildRequest } from "./tanstackWorkerBuildPolicy";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
const base: ProductionBuildJobRequestV1 = {
  protocolVersion: 1, operation: "production-build", buildProjectId: "test-project",
  sourceVersion: 1, stackId: "tanstack-start-v1", templateId: "tanstack-start-v1",
  files: [
    { path: "package.json", content: JSON.stringify({packageManager:"pnpm@10.33.0",scripts:{build:"vite build && tsc --noEmit"}}) },
    { path: "pnpm-lock.yaml", content: "lockfileVersion: '9.0'" },
    { path: "vite.config.ts", content: "export default {}" },
    { path: "tsconfig.json", content: "{}" },
    { path: "src/router.tsx", content: "export {}" },
    { path: "src/routes/__root.tsx", content: "export {}" },
  ],
};
describe("staged TanStack isolated build entry", () => {
  it("accepts only canonical server-capable requests", () => {
    expect(() => assertTanstackWorkerBuildRequest(base)).not.toThrow();
    expect(() => assertTanstackWorkerBuildRequest({...base,stackId:"react-vite-v1"})).toThrow(/canonical/);
    expect(() => assertTanstackWorkerBuildRequest({...base,templateId:"react-vite-v1"})).toThrow(/canonical/);
  });
  it("requires SSR sources and known build scripts", () => {
    expect(() => assertTanstackWorkerBuildRequest({...base,files:base.files.filter(f=>f.path!=="src/router.tsx")})).toThrow(/router/);
    expect(() => assertTanstackWorkerBuildRequest({...base,files:base.files.map(f=>f.path==="package.json"?{...f,content:'{"scripts":{"build":"sh ./malicious.sh"}}'}:f)})).toThrow(/canonical/);
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
describe("isolated Worker compiler ownership", () => {
  const source = readFileSync(resolve(process.cwd(), "src/services/build/tanstackWorkerBuild.ts"), "utf8");
  const sandbox = readFileSync(resolve(process.cwd(), "src/services/build/executeProductionBuild.ts"), "utf8");
  it("runs trusted direct argv only and requires strict cleanup on every build step", () => {
    expect(source.match(/strictCleanup:\s*true/g)?.length).toBeGreaterThanOrEqual(3);
    expect(source.match(/tanstackRunId:\s*runId/g)?.length).toBeGreaterThanOrEqual(3);
    expect(source).toContain('const options = {workspaceDir, step:"install" as const, strictCleanup:true, tanstackRunId:runId');
    expect(source).toContain('command: ["pnpm", "exec", "vite", "build"]');
    expect(source).toContain('command: ["pnpm", "exec", "tsc", "--noEmit"]');
    expect(source).toMatch(/command:\s*\["pnpm",\s*"install",\s*"--frozen-lockfile",\s*"--ignore-scripts"\]/);
    expect(source).not.toContain("child_process");
    expect(source).not.toContain("request.command");
  });
  it("cleans workspace even when permission setup, compilation, or artifact check fails", () => {
    const start = source.indexOf("  try {", source.indexOf("const runId"));
    const permissions = source.indexOf("ensureWorkspaceWritableForShellUser(workspaceDir)");
    const finallyPos = source.indexOf("  } finally {", start);
    expect(start).toBeGreaterThan(-1);
    expect(permissions).toBeGreaterThan(start);
    expect(finallyPos).toBeGreaterThan(permissions);
    const cleanup = source.indexOf('await timed("workspace-cleanup",()=>cleanupWorkspaceNow(workspaceDir))', finallyPos);
    const reconciliation = source.indexOf('throw new Error("Worker build cleanup requires Runner reconciliation.")', finallyPos);
    const clearJournal = source.indexOf('await journal.clear()', finallyPos);
    expect(reconciliation).toBeGreaterThan(finallyPos);
    expect(cleanup).toBeGreaterThan(reconciliation);
    expect(clearJournal).toBeGreaterThan(cleanup);
    // Instrumentation must await the actual operation and let a rejected operation propagate.
    const timingStart = source.indexOf("const timed = async");
    const timingEnd = source.indexOf("if (journal) await timed", timingStart);
    expect(timingStart).toBeGreaterThan(-1);
    expect(timingEnd).toBeGreaterThan(timingStart);
    const timing = source.slice(timingStart, timingEnd);
    expect(timing).toMatch(/try\s*\{\s*const result\s*=\s*await work\(\);\s*outcome\s*=\s*"completed";\s*return result;\s*\}\s*finally\s*\{/);
    expect(timing).not.toMatch(/\bcatch\b/);
  });
  it("runs build containers without network or elevated sandbox privileges", () => {
    expect(sandbox).toContain('args.step ===');
    expect(sandbox).toContain('"build"');
    expect(sandbox).toContain('"none"');
    expect(sandbox).toContain('Privileged:');
    expect(sandbox).toContain('false,');
  });
});


describe("publish source fingerprint",()=>{
  it("binds the exact canonical text and binary snapshot before compilation",()=>{
    const source=readFileSync(resolve(process.cwd(),"src/services/build/tanstackWorkerBuild.ts"),"utf8");
    expect(source).toContain('JSON.stringify({files: request.files, binaryFiles: request.binaryFiles ?? []})');
    const fingerprint = source.indexOf("const snapshotSha256 =");
    const workspace = source.indexOf('await timed("workspace",()=>createWorkspace(');
    const compile = source.indexOf('await timed("vite-build",()=>executeBuildStep(');
    expect(fingerprint).toBeGreaterThan(-1);
    expect(workspace).toBeGreaterThan(fingerprint);
    expect(compile).toBeGreaterThan(workspace);
    expect(source).toContain("snapshotSha256, artifact,");
  });
});

describe("private initial dependency authority",()=>{
  it("never mints publishing-related dependency export authority for source version zero",()=>{
    const source=readFileSync(resolve(process.cwd(),"src/services/build/tanstackWorkerBuild.ts"),"utf8");
    expect(source).toContain('runtimeDependencies && request.sourceVersion>0 && ownerKey');
    expect(source.indexOf("request.sourceVersion>0")).toBeLessThan(source.indexOf("mintDependencyExportTicket(ownerKey"));
  });
});


it("holds a shared dependency lease until strict container cleanup succeeds",()=>{
  const source=readFileSync(resolve(process.cwd(),"src/services/build/tanstackWorkerBuild.ts"),"utf8");
  expect(source.indexOf("authorizeTanstackBuildDependencies(request)")).toBeLessThan(source.indexOf("prepareTanstackPreviewDependencies({"));
  expect(source).toContain('tanstackPreviewDependencyKey(ownerKey,request,identity,"standard")');
  expect(source).toContain("pinPublishedForRuntime:true");
  expect(source).not.toContain("publishDetached:true");
  expect(source).toContain("...image, ...dependencyMount");
  expect(source).toContain("dependencies:{immutableImageId:dependencyContext.immutableImageId,...dependencyMount}");
  const allocation=source.indexOf('await timed("workspace",()=>createWorkspace(');
  const allocationCatch=source.indexOf('})).catch(error=>{',allocation);
  const execution=source.indexOf('let liveContainer = false;',allocation);
  const releaseBeforeExecution=source.indexOf("dependencyLease?.release()",allocationCatch);
  expect(allocation).toBeGreaterThan(-1);
  expect(allocationCatch).toBeGreaterThan(allocation);
  expect(releaseBeforeExecution).toBeGreaterThan(allocationCatch);
  expect(releaseBeforeExecution).toBeLessThan(execution);
  expect(source.slice(releaseBeforeExecution,execution)).toMatch(/dependencyLease\?\.release\(\);\s*throw error;\s*\}\);/);
  const guard=source.indexOf('if (liveContainer || liveBrowser || journal?.current.containerId || journal?.current.browserContainerId)');
  const rejection=source.indexOf('throw new Error("Worker build cleanup requires Runner reconciliation.")',guard);
  const release=source.indexOf("dependencyLease?.release()",execution);
  expect(guard).toBeGreaterThan(execution);
  expect(rejection).toBeGreaterThan(guard);
  expect(release).toBeGreaterThan(rejection);
  expect(source.lastIndexOf("dependencyLease?.release()")).toBe(release);
  expect(source.match(/dependencyLease\?\.release\(\)/g)).toHaveLength(2);
  expect(source.indexOf('await timed("workspace-cleanup"',release)).toBeGreaterThan(release);
});
