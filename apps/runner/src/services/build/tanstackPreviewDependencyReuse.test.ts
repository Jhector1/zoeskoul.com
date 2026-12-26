import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { createWorkspace } from "../workspace/createWorkspace.js";
import { PreviewDependencyLayerStore } from "./previewDependencyLayerStore.js";
import {
  prepareTanstackPreviewDependencies,
  beginTanstackPreviewDependencyLookup,
  tanstackPreviewDependencyKey,
} from "./tanstackPreviewDockerDriver.js";
import { createTanstackPreviewIdentity } from "./tanstackPreviewIdentity.js";
import { PreviewObservability } from "./previewObservability.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function scratch() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zoebuild-reuse-test-"));
  roots.push(root);
  return root;
}

function request(overrides: Partial<ProductionBuildJobRequestV1> = {}): ProductionBuildJobRequestV1 {
  return {
    protocolVersion: 1,
    operation: "production-build",
    buildProjectId: "project-a",
    sourceVersion: 1,
    stackId: "tanstack-start-v1",
    templateId: "tanstack-start-v1",
    files: [
      { path: "package.json", content: '{"dependencies":{"react":"19.0.0"}}' },
      { path: "pnpm-lock.yaml", content: "lockfileVersion: '9.0'" },
      { path: "zoebuild-dependency-approval.json", content: '{"approved":true}' },
      { path: "src/main.tsx", content: "export default 1" },
    ],
    ...overrides,
  };
}

async function writeInstalledTree(workspace: string) {
  const pkg = path.join(workspace, "node_modules", ".pnpm", "react", "node_modules", "react");
  await fs.mkdir(pkg, { recursive: true });
  await fs.writeFile(path.join(pkg, "index.js"), "export const version='19.0.0'\n");
  await fs.symlink(".pnpm/react/node_modules/react", path.join(workspace, "node_modules", "react"));
}

describe("Wave 3 verified TanStack dependency reuse", () => {
  it("installs and publishes once, then performs zero install calls on a verified hit", async () => {
    const root = await scratch();
    const store = new PreviewDependencyLayerStore(root);
    const source = request();
    const identity = createTanstackPreviewIdentity(source, `sha256:${"a".repeat(64)}`);
    const key = tanstackPreviewDependencyKey("owner-a", source, identity);
    let installs = 0;

    const first = path.join(root, "first");
    await fs.mkdir(first);
    const miss = await prepareTanstackPreviewDependencies({
      store, key, workspaceDir: first,
      install: async () => { installs += 1; await writeInstalledTree(first); },
    });
    expect(miss).toEqual({ mode: "private-install", lease: null });
    expect(await fs.readFile(path.join(first, "node_modules", "react", "index.js"), "utf8"))
      .toContain("19.0.0");

    const second = path.join(root, "second");
    await fs.mkdir(second);
    const telemetry = new PreviewObservability(() => 1)
      .beginOperation({ startKind: "cold", reuseCandidate: false });
    const hit = await prepareTanstackPreviewDependencies({
      store, key, workspaceDir: second,
      beforePrivateInstall:async()=>{throw Error("cache hit reserved private install");},
      telemetry,
      install: async () => { installs += 1; throw new Error("cache hit launched install"); },
    });
    expect(hit.mode).toBe("hit");
    expect(hit.lease).not.toBeNull();
    expect(installs).toBe(1);
    telemetry.finish("ok");
    expect(telemetry.snapshot().stages.dependency_install).toEqual({
      outcome: "skipped", reason: "cache_hit",
    });
    expect(await fs.lstat(path.join(second, "node_modules")).catch(() => null)).toBeNull();
    hit.lease!.release();
  });

  it("reuses across source revisions only when the approved dependency identity is exact", () => {
    const original = request();
    const imageA = `sha256:${"a".repeat(64)}`;
    const originalIdentity = createTanstackPreviewIdentity(original, imageA);
    // Preview installs differ in memory admission, not the exact dependency
    // installation identity. A Worker uses its own real resource context.
    expect(tanstackPreviewDependencyKey("owner-a",original,originalIdentity,"standard"))
      .toBe(tanstackPreviewDependencyKey("owner-a",original,originalIdentity));
    const changedSource = request({ sourceVersion: 2, files: original.files.map(file =>
      file.path === "src/main.tsx" ? { ...file, content: "export default 2" } : file) });
    expect(tanstackPreviewDependencyKey("owner-a", original, originalIdentity)).toBe(
      tanstackPreviewDependencyKey(
        "owner-a", changedSource, createTanstackPreviewIdentity(changedSource, imageA),
      ),
    );

    for (const [pathname, content] of [
      ["package.json", '{"dependencies":{"react":"19.1.0"}}'],
      ["pnpm-lock.yaml", "different-lock"],
      ["zoebuild-dependency-approval.json", '{"approved":false}'],
    ] as const) {
      const changed = request({ files: original.files.map(file =>
        file.path === pathname ? { ...file, content } : file) });
      expect(tanstackPreviewDependencyKey(
        "owner-a", changed, createTanstackPreviewIdentity(changed, imageA),
      )).not.toBe(tanstackPreviewDependencyKey("owner-a", original, originalIdentity));
    }
    expect(tanstackPreviewDependencyKey("owner-b", original, originalIdentity))
      .not.toBe(tanstackPreviewDependencyKey("owner-a", original, originalIdentity));
    expect(tanstackPreviewDependencyKey(
      "owner-a", request({ buildProjectId: "project-b" }), originalIdentity,
    )).not.toBe(tanstackPreviewDependencyKey("owner-a", original, originalIdentity));
    const imageB = `sha256:${"b".repeat(64)}`;
    expect(tanstackPreviewDependencyKey(
      "owner-a", original, createTanstackPreviewIdentity(original, imageB),
    )).not.toBe(tanstackPreviewDependencyKey("owner-a", original, originalIdentity));
  });

  it("falls back to the authorized private install when the cache root is unavailable", async () => {
    const root = await scratch();
    await fs.writeFile(path.join(root, ".zoebuild-preview-dependency-layers-v1"), "blocked");
    const store = new PreviewDependencyLayerStore(root);
    const workspace = path.join(root, "workspace");
    await fs.mkdir(workspace);
    let installs = 0;
    const result = await prepareTanstackPreviewDependencies({
      store, key: "c".repeat(64), workspaceDir: workspace,
      install: async () => { installs += 1; await writeInstalledTree(workspace); },
    });
    expect(result).toEqual({ mode: "private-install", lease: null });
    expect(installs).toBe(1);
    expect(store.snapshot()).toMatchObject({ unavailable: 1, publishSkipped: 1 });
  });
});


describe("FAST14 overlapping native dependency verification", () => {
  it("begins lookup before workspace completion and transfers a hit only once", async () => {
    const lease = {nodeModulesDir:"/private/tree",release:vi.fn()};
    const lookup = vi.fn(async () => ({outcome:"hit" as const,verificationMs:5,lease}));
    const pending = beginTanstackPreviewDependencyLookup({lookup}, "a".repeat(64));
    await Promise.resolve();
    expect(lookup).toHaveBeenCalledOnce();
    expect((await pending.take()).lease).toBe(lease);
    await pending.discard();
    expect(lease.release).not.toHaveBeenCalled();
    await expect(pending.take()).rejects.toThrow("already consumed");
    lease.release();
  });

  it("returns a lease arriving after a workspace failure exactly once", async () => {
    const lease = {nodeModulesDir:"/private/tree",release:vi.fn()};
    let resolve!: (value: {outcome:"hit";verificationMs:number;lease:typeof lease})=>void;
    const pending = beginTanstackPreviewDependencyLookup({lookup:()=>new Promise(r=>{resolve=r;})}, "a".repeat(64));
    await Promise.resolve();
    const discarded = pending.discard();
    resolve({outcome:"hit",verificationMs:5,lease});
    await discarded;
    await pending.discard();
    expect(lease.release).toHaveBeenCalledOnce();
    await expect(pending.take()).rejects.toThrow("already consumed");
  });

  it("settles failed lookup safely before a workspace is ready", async () => {
    const failure=Error("verification unavailable");
    const failed=()=>beginTanstackPreviewDependencyLookup({lookup:async()=>{throw failure;}}, "b".repeat(64));
    const pending=failed();
    await Promise.resolve();
    await expect(pending.take()).rejects.toBe(failure);
    await expect(failed().discard()).resolves.toBeUndefined();
  });

  it("uses the prefetched hit without another lookup or install", async () => {
    const root=await scratch();
    const store=new PreviewDependencyLayerStore(root);
    const lease={nodeModulesDir:"/private/tree",release:vi.fn()};
    const lookup=vi.spyOn(store,"lookup").mockResolvedValue({outcome:"hit",verificationMs:5,lease});
    const install=vi.fn(async()=>undefined);
    const key="c".repeat(64);
    const pending=beginTanstackPreviewDependencyLookup(store,key);
    const result=await prepareTanstackPreviewDependencies({store,key,workspaceDir:root,install,lookup:()=>pending.take()});
    expect(result).toEqual({mode:"hit",lease});
    expect(lookup).toHaveBeenCalledOnce();
    expect(install).not.toHaveBeenCalled();
    lease.release();
  });
});


it("native private installs release at the detached source boundary without awaiting publication", async () => {
  const root=await scratch();
  const store=new PreviewDependencyLayerStore(root);
  vi.spyOn(store,"lookup").mockResolvedValue({outcome:"miss",verificationMs:null,lease:null});
  const stage=vi.spyOn(store,"stageForPublication").mockResolvedValue({completion:new Promise<"published"|"skipped">(()=>{})});
  const publish=vi.spyOn(store,"publish");
  const install=vi.fn(async()=>{});
  const key="c".repeat(64);
  expect(await prepareTanstackPreviewDependencies({store,key,workspaceDir:root,install,publishDetached:true})).toEqual({mode:"private-install",lease:null});
  expect(install).toHaveBeenCalledOnce();
  expect(stage).toHaveBeenCalledWith(key,root);
  expect(publish).not.toHaveBeenCalled();
});

it("release-capable cold builds hold the newly verified dependency lease",async()=>{
  const root=await scratch();const store=new PreviewDependencyLayerStore(root);
  vi.spyOn(store,"lookup").mockResolvedValue({outcome:"miss",verificationMs:null,lease:null});
  const lease={nodeModulesDir:"/private/tree",release:vi.fn()};
  const publish=vi.spyOn(store,"publish").mockResolvedValue(lease);const install=vi.fn(async()=>{});
  const result=await prepareTanstackPreviewDependencies({store,key:"c".repeat(64),workspaceDir:root,install,pinPublishedForRuntime:true});
  expect(result).toEqual({mode:"private-install",lease});expect(install).toHaveBeenCalledOnce();expect(publish).toHaveBeenCalledOnce();expect(lease.release).not.toHaveBeenCalled();lease.release();
});

it("publishes a registry-only install before materializing private source; next project uses the same verified layer",async()=>{
  const deps=[{path:"package.json",content:'{"private":true}'},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'\n"}];
  const key="e".repeat(64);const root=await scratch();const store=new PreviewDependencyLayerStore(root);
  const first=await createWorkspace(deps);roots.push(first);const second=await createWorkspace(deps);roots.push(second);
  const original=store.publish.bind(store);const publish=vi.spyOn(store,"publish"); // preserve actual store behavior through the spy
  publish.mockImplementation(async (k,dir)=>{await expect(fs.lstat(path.join(dir,"src"))).rejects.toMatchObject({code:"ENOENT"});return original(k,dir);});
  const install=vi.fn(async()=>{await expect(fs.lstat(path.join(first,"src"))).rejects.toMatchObject({code:"ENOENT"});await writeInstalledTree(first);});
  const a=await prepareTanstackPreviewDependencies({store,key,workspaceDir:first,install,pinPublishedForRuntime:true,registeredSource:{trustedFiles:deps,files:[...deps,{path:"src/index.ts",content:"owner A"}]}});
  expect(a.mode).toBe("private-install");expect(a.lease).not.toBeNull();a.lease?.release();
  expect(await fs.readFile(path.join(first,"src/index.ts"),"utf8")).toBe("owner A");
  const b=await prepareTanstackPreviewDependencies({store,key,workspaceDir:second,install,pinPublishedForRuntime:true,registeredSource:{trustedFiles:deps,files:[...deps,{path:"src/index.ts",content:"owner B"}]}});
  expect(b.mode).toBe("hit");expect(install).toHaveBeenCalledOnce();expect(publish).toHaveBeenCalledOnce();expect(await fs.readFile(path.join(second,"src/index.ts"),"utf8")).toBe("owner B");b.lease?.release();
});
