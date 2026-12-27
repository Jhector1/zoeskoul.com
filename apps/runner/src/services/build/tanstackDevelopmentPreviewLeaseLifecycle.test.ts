import {previewCapacityWaitQueue} from "./tanstackPreviewCapacity.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Exercise the actual admission predicate without touching the host's operator marker.
const admission = vi.hoisted(() => ({ marker: "", directory: "" }));
vi.mock("./zoebuildPreviewAdmission.js", async (original) => {
  const actual = await original<typeof import("./zoebuildPreviewAdmission.js")>();
  return { ...actual, assertZoebuildPreviewAdmissionOpen: () => {
    if (!admission.marker) throw new actual.ZoebuildPreviewMaintenanceError();
    actual.assertZoebuildPreviewAdmissionOpen(admission.marker);
  } };
});
// Each scenario owns its own real start-rate bucket; keep one actor within
// a scenario so reuse, replacement, and admission still exercise real limits.
let ownerKey: string;
beforeEach(() => {
  ownerKey = `actor-${randomUUID()}`;
  vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_DOMAIN","localhost");
  admission.directory = mkdtempSync(join(tmpdir(), "zoebuild-test-admission-"));
  admission.marker = join(admission.directory, "open");
  writeFileSync(admission.marker, "", { mode: 0o600, flag: "wx" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  if (admission.directory) rmSync(admission.directory, { recursive: true, force: true });
  admission.marker = admission.directory = "";
});
// Avoid connecting to Docker in reattachment tests: readiness probes are
// separately covered by the preview transport tests.
vi.mock("./tanstackPreviewDockerTransport.js", () => ({
  fetchTanstackHttpInsideSandbox: vi.fn(),
  fetchNativeApplicationHttpInsideSandbox: vi.fn(async () => ({
    status:200,headers:{"content-type":"text/html"},bodyBase64:Buffer.from("<html><head></head><body>OK</body></html>").toString("base64"),setCookies:[],
  })),
  retireTanstackHttpWorker:vi.fn(async()=>undefined),
}));
import { randomUUID } from "node:crypto";
import { env } from "../../lib/env.js";
import { PROJECT_DEPENDENCY_APPROVAL_PATH } from "@zoeskoul/build-preparation";
import { createTanstackPreviewIdentity } from "./tanstackPreviewIdentity.js";
import { fetchNativeApplicationHttpInsideSandbox } from "./tanstackPreviewDockerTransport.js";
import { sharedFullStackPreviews } from "./sharedPreviewRegistry.js";
import { sharedPreviewStartCoordinator,sharedPreviewProjectDrains } from "./sharedPreviewRuntimeState.js";
import { previewObservability } from "./previewObservability.js";
import { unlinkSync } from "node:fs";
import { trustedTanstackDevelopmentSources } from "./tanstackDevelopmentSourceStore.js";
import { trustedTanstackDevelopmentWorkspaces } from "./tanstackDevelopmentWorkspaceStore.js";
import { startAdmittedTanstackPreview, startAdmittedTanstackDevelopmentPreview,
  fetchAdmittedTanstackPreview, fetchOwnedTanstackPreview,
  resolveAdmittedTanstackPreviewCapability, verifyAdmittedTanstackPreviewReady,
} from "./tanstackPreviewSharedLifecycle.js";

const request = { operation:"production-build" as const, protocolVersion:1 as const,
  buildProjectId:"project", sourceVersion:7, stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
  files:[{path:"package.json",content:"{}"}] };
const identity = { sourceFingerprint:"source-7", dependencyFingerprint:"deps",
  runtimeImageId:`sha256:${"c".repeat(64)}`,fingerprint:"fp-7" };
// Health now checks the exact admitted source before probing the sandbox.
// Keep the deliberately incomplete request above for non-reattachment tests.
const healthySource = {...request,files:[
  {path:"package.json",content:"{}"},
  {path:"pnpm-lock.yaml",content:"lockfileVersion: 9.0"},
  {path:PROJECT_DEPENDENCY_APPROVAL_PATH,content:"approved"},
]};
const healthyIdentity = createTanstackPreviewIdentity(healthySource,identity.runtimeImageId);
const page = {status:200,headers:{"content-type":"text/html"},bodyBase64:Buffer.from("<html><head></head><body>ready</body></html>").toString("base64")};
function makeDriver() {
  const id = randomUUID();
  const workspaceDir = `${env.workspaceRoot}/zoeskoul-run-${id}`;
  const destroy = vi.fn(async () => undefined);
  const cleanup = vi.fn(async () => undefined);
  return {workspaceDir,destroy,cleanup,driver:{prepare:async()=>workspaceDir,
    launch:async()=>"b".repeat(64), probe:async()=>page,
    destroy,cleanup,now:()=>1,sleep:async()=>undefined}};
}
afterEach(async()=>{
  for(const lease of sharedFullStackPreviews.list()) await sharedFullStackPreviews.close(lease.id);
  sharedFullStackPreviews.resetForTests();previewCapacityWaitQueue.resetForTests();
});
describe("development lease minting remains internal", () => {
  it("existing start path stays immutable and has no trusted writable handle",async()=>{
    const d = makeDriver();
    const started=await startAdmittedTanstackPreview({ ownerKey,request,identity,
      authorize:async()=>undefined,driverFactory:()=>d.driver });
    const lease=sharedFullStackPreviews.get(started.previewId)!;
    expect(lease.mode).toBe("immutable");
    expect(trustedTanstackDevelopmentWorkspaces.resolve(lease)).toBeNull();
  });
  it("mints a driver-owned handle after readiness and revokes only after close",async()=>{
    const d=makeDriver();
    const started=await startAdmittedTanstackDevelopmentPreview({ownerKey,request,identity,
      authorize:async()=>undefined,driverFactory:()=>d.driver});
    const lease=sharedFullStackPreviews.get(started.previewId)!;
    expect(lease.mode).toBe("development");
    expect(trustedTanstackDevelopmentWorkspaces.resolve(lease)).toMatchObject({
      previewId:started.previewId,workspaceRoot:env.workspaceRoot,
      workspaceDir:d.workspaceDir, sourceVersion:7,identityFingerprint:"fp-7",
    });
    await expect(fetchAdmittedTanstackPreview({previewId:started.previewId,
      path:started.basePath,method:"GET"})).rejects.toThrow("Preview not found.");
    expect(()=>resolveAdmittedTanstackPreviewCapability({previewId:started.previewId,
      path:started.basePath})).toThrow("Preview not found.");
    await expect(fetchOwnedTanstackPreview({ownerKey,previewId:started.previewId,
      buildProjectId:"project",sourceVersion:7,path:started.basePath,method:"GET"}))
      .rejects.toThrow("Preview not found.");
    expect(await verifyAdmittedTanstackPreviewReady({ownerKey,preview:started})).toBe(false);
    await sharedFullStackPreviews.close(started.previewId);
    expect(trustedTanstackDevelopmentWorkspaces.resolve(lease)).toBeNull();
    expect(d.destroy).toHaveBeenCalledOnce();
    expect(d.cleanup).toHaveBeenCalledOnce();
  });
  it("authorization refusal prevents workspace handle registration",async()=>{
    const d=makeDriver();
    await expect(startAdmittedTanstackDevelopmentPreview({ownerKey,request,identity,
      authorize:async()=>{throw new Error("unauthorized")},driverFactory:()=>d.driver}))
      .rejects.toThrow("unauthorized");
    expect(sharedFullStackPreviews.count()).toBe(0);
    expect(d.destroy).not.toHaveBeenCalled();
  });
});

describe("Phase 4D readiness and non-destructive development startup", () => {
  it("checks authority twice and refuses a superseded revision after readiness",async()=>{
    const d=makeDriver();
    const authorize=vi.fn(async()=>{
      if(authorize.mock.calls.length === 2) throw Error("DB revision superseded");
    });
    await expect(startAdmittedTanstackDevelopmentPreview({ownerKey,request,identity,
      authorize,driverFactory:()=>d.driver})).rejects.toThrow("DB revision superseded");
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(d.destroy).toHaveBeenCalledOnce();
    expect(d.cleanup).toHaveBeenCalledOnce();
    expect(sharedFullStackPreviews.count()).toBe(0);
  });
  it("replaces a development lease whose trusted identity cannot be reattached",async()=>{
    const firstDriver=makeDriver();
    const first=await startAdmittedTanstackDevelopmentPreview({ownerKey,request,identity,
      authorize:async()=>undefined,driverFactory:()=>firstDriver.driver});
    const secondDriver=makeDriver();
    const second=await startAdmittedTanstackDevelopmentPreview({ownerKey,request,identity,
      authorize:async()=>undefined,driverFactory:()=>secondDriver.driver});
    expect(second.previewId).not.toBe(first.previewId);
    expect(sharedFullStackPreviews.get(first.previewId)).toBeNull();
    expect(sharedFullStackPreviews.get(second.previewId)?.mode).toBe("development");
    expect(firstDriver.destroy).toHaveBeenCalledOnce();
  });
  it("development startup transitions an owned immutable preview in one slot",async()=>{
    const firstDriver=makeDriver();
    const first=await startAdmittedTanstackPreview({ownerKey,request,identity,
      authorize:async()=>undefined,driverFactory:()=>firstDriver.driver});
    const secondDriver=makeDriver();
    const second=await startAdmittedTanstackDevelopmentPreview({ownerKey,request,identity,
      authorize:async()=>undefined,driverFactory:()=>secondDriver.driver});
    expect(sharedFullStackPreviews.get(first.previewId)).toBeNull();
    expect(sharedFullStackPreviews.get(second.previewId)?.mode).toBe("development");
    expect(firstDriver.destroy).toHaveBeenCalledOnce();
  });
  it("reauthorizes immediately before an owned mode transition",async()=>{
    const firstDriver=makeDriver();
    await startAdmittedTanstackPreview({ownerKey,request,identity,
      authorize:async()=>undefined,driverFactory:()=>firstDriver.driver});
    const authorize=vi.fn(async()=>undefined);
    firstDriver.destroy.mockImplementationOnce(async()=>{
      expect(authorize).toHaveBeenCalledTimes(2);
    });
    const secondDriver=makeDriver();
    await startAdmittedTanstackDevelopmentPreview({ownerKey,request,identity,
      authorize,driverFactory:()=>secondDriver.driver});
    // Initial admission, destructive transition, and post-readiness publish.
    expect(authorize).toHaveBeenCalledTimes(3);
  });
  it("immutable fallback cannot destroy a healthy development lease",async()=>{
    const developmentDriver=makeDriver();
    const input={ownerKey,request:healthySource,identity:healthyIdentity,
      authorize:async()=>undefined};
    const development=await startAdmittedTanstackDevelopmentPreview({...input,
      driverFactory:()=>developmentDriver.driver});
    const lease=sharedFullStackPreviews.get(development.previewId)!;
    expect(trustedTanstackDevelopmentSources.resolve(lease)).toEqual(healthySource);
    const fallbackFactory=vi.fn(()=>makeDriver().driver);
    vi.mocked(fetchNativeApplicationHttpInsideSandbox).mockClear();
    await expect(startAdmittedTanstackPreview({...input,driverFactory:fallbackFactory}))
      .rejects.toThrow("Healthy development preview owns");
    expect(vi.mocked(fetchNativeApplicationHttpInsideSandbox)).toHaveBeenCalledOnce();
    expect(sharedFullStackPreviews.get(development.previewId)?.mode).toBe("development");
    expect(sharedFullStackPreviews.count()).toBe(1);
    expect(developmentDriver.destroy).not.toHaveBeenCalled();
    expect(fallbackFactory).not.toHaveBeenCalled();
  });
  it("settles an incremental update before judging development health",async()=>{
    const developmentDriver=makeDriver();
    const input={ownerKey,request:healthySource,identity:healthyIdentity,
      authorize:async()=>undefined};
    const development=await startAdmittedTanstackDevelopmentPreview({...input,
      driverFactory:()=>developmentDriver.driver});
    expect(trustedTanstackDevelopmentSources.resolve(sharedFullStackPreviews.get(development.previewId)!)).toEqual(healthySource);
    let release!:()=>void;
    const update=sharedFullStackPreviews.withDevelopmentUpdate(development.previewId,async()=>
      new Promise<void>(resolve=>{release=resolve;}));
    await vi.waitFor(()=>expect(release).toBeTypeOf("function"));
    vi.mocked(fetchNativeApplicationHttpInsideSandbox).mockClear();
    const fallbackFactory=vi.fn(()=>makeDriver().driver);
    const authorize=vi.fn(async()=>undefined);
    const fallback=startAdmittedTanstackPreview({...input,authorize,driverFactory:fallbackFactory});
    const rejection=expect(fallback).rejects.toThrow("Healthy development preview owns");
    try {
      await vi.waitFor(()=>expect(authorize).toHaveBeenCalledOnce());
      expect(vi.mocked(fetchNativeApplicationHttpInsideSandbox)).not.toHaveBeenCalled();
      expect(developmentDriver.destroy).not.toHaveBeenCalled();
      expect(fallbackFactory).not.toHaveBeenCalled();
    } finally { release(); await update; }
    await rejection;
    expect(vi.mocked(fetchNativeApplicationHttpInsideSandbox)).toHaveBeenCalledOnce();
    expect(sharedFullStackPreviews.get(development.previewId)?.mode).toBe("development");
    expect(sharedFullStackPreviews.count()).toBe(1);
    expect(developmentDriver.destroy).not.toHaveBeenCalled();
    expect(fallbackFactory).not.toHaveBeenCalled();
  });
});


describe("Phase 4F5H3 authorized development lease reattachment",()=>{
  const source=healthySource;
  const exactIdentity=healthyIdentity;
  it.each(["oj","vite"] as const)("reuses an exact %s lease without entering an idle queue or preparing another workspace",async toolchain=>{
    const identity=createTanstackPreviewIdentity(source,exactIdentity.runtimeImageId,toolchain);
    const factory=vi.fn(()=>makeDriver().driver),authorize=vi.fn(async()=>undefined);
    const input={ownerKey,request:source,identity,authorize,driverFactory:factory};
    const first=await startAdmittedTanstackDevelopmentPreview(input);
    const telemetry=previewObservability.beginNativeStartup();
    expect(await startAdmittedTanstackDevelopmentPreview({...input,telemetry})).toEqual(first);
    telemetry.finish("ok");
    expect(telemetry.snapshot().stages.queue_wait.outcome).toBe("skipped");
    expect(telemetry.attribution().phases.reuse_health_check?.visits).toBe(1);
    expect(factory).toHaveBeenCalledOnce();
    expect(authorize).toHaveBeenCalledTimes(4);
  });
  it("reuses an exact authorized live lease without launching a second container",async()=>{
    const firstDriver=makeDriver();
    const authorize=vi.fn(async()=>undefined);
    const input={ownerKey,request:source,identity:exactIdentity,
      authorize,driverFactory:()=>firstDriver.driver};
    const first=await startAdmittedTanstackDevelopmentPreview(input);
    const unusedDriver=makeDriver();
    const second=await startAdmittedTanstackDevelopmentPreview({
      ...input,driverFactory:()=>unusedDriver.driver,
    });
    expect(second).toEqual(first);
    expect(authorize).toHaveBeenCalledTimes(4);
    expect(sharedFullStackPreviews.snapshot().totalReserved).toBe(1);
    expect(firstDriver.destroy).not.toHaveBeenCalled();
    expect(unusedDriver.destroy).not.toHaveBeenCalled();
  });
  it("coalesces concurrent same-project starts and survives one transient readiness failure",async()=>{
    const d=makeDriver(),factory=vi.fn(()=>d.driver);
    const input={ownerKey,request:source,identity:exactIdentity,authorize:async()=>undefined,driverFactory:factory};
    const [first,second]=await Promise.all([startAdmittedTanstackDevelopmentPreview(input),startAdmittedTanstackDevelopmentPreview(input)]);
    expect(second).toEqual(first);expect(factory).toHaveBeenCalledOnce();
    vi.mocked(fetchNativeApplicationHttpInsideSandbox).mockRejectedValueOnce(Error("transient readiness"));
    expect(await startAdmittedTanstackDevelopmentPreview(input)).toEqual(first);
    expect(factory).toHaveBeenCalledOnce();expect(d.destroy).not.toHaveBeenCalled();
  });
  it("replaces a mismatched saved revision only after authoritative admission",async()=>{
    const d=makeDriver();
    const input={ownerKey,request:source,identity:exactIdentity,
      authorize:async()=>undefined,driverFactory:()=>d.driver};
    const first=await startAdmittedTanstackDevelopmentPreview(input);
    const wrong={...source,sourceVersion:source.sourceVersion+1};
    const unused=makeDriver();
    const replaced=await startAdmittedTanstackDevelopmentPreview({...input,
      request:wrong,identity:createTanstackPreviewIdentity(wrong,exactIdentity.runtimeImageId),
      driverFactory:()=>unused.driver,
    });
    expect(replaced.sourceVersion).toBe(wrong.sourceVersion);
    expect(sharedFullStackPreviews.get(first.previewId)).toBeNull();
    expect(d.destroy).toHaveBeenCalledOnce();
    expect(unused.destroy).not.toHaveBeenCalled();
  });
  it("reauthorizes after health and rejects a changed authoritative source",async()=>{
    const d=makeDriver();
    const input={ownerKey,request:source,identity:exactIdentity,
      authorize:async()=>undefined,driverFactory:()=>d.driver};
    const first=await startAdmittedTanstackDevelopmentPreview(input);
    const authorize=vi.fn(async()=>{if(authorize.mock.calls.length===2)throw Error("source superseded")});
    await expect(startAdmittedTanstackDevelopmentPreview({...input,authorize}))
      .rejects.toThrow("source superseded");
    expect(sharedFullStackPreviews.get(first.previewId)?.mode).toBe("development");
  });
  it("waits for an active update instead of destroying a healthy lease",async()=>{
    const d=makeDriver();
    const input={ownerKey,request:source,identity:exactIdentity,
      authorize:vi.fn(async()=>undefined),driverFactory:()=>d.driver};
    const first=await startAdmittedTanstackDevelopmentPreview(input);
    let release!:()=>void;
    const update=sharedFullStackPreviews.withDevelopmentUpdate(first.previewId,async()=>
      new Promise<void>(resolve=>{release=resolve;}));
    await vi.waitFor(()=>expect(release).toBeTypeOf("function"));
    const reattach=startAdmittedTanstackDevelopmentPreview(input);
    await Promise.resolve();
    expect(d.destroy).not.toHaveBeenCalled();
    release();await update;
    expect((await reattach).previewId).toBe(first.previewId);
    expect(d.destroy).not.toHaveBeenCalled();
  });
  it("never replaces a newer development revision with a stale request",async()=>{
    const d=makeDriver();
    const newer={...source,sourceVersion:source.sourceVersion+1};
    const newerIdentity=createTanstackPreviewIdentity(newer,exactIdentity.runtimeImageId);
    const first=await startAdmittedTanstackDevelopmentPreview({ownerKey,request:newer,
      identity:newerIdentity,authorize:async()=>undefined,driverFactory:()=>d.driver});
    await expect(startAdmittedTanstackDevelopmentPreview({ownerKey,request:source,
      identity:exactIdentity,authorize:async()=>undefined,driverFactory:()=>makeDriver().driver}))
      .rejects.toThrow("stale");
    expect(sharedFullStackPreviews.get(first.previewId)?.sourceVersion).toBe(newer.sourceVersion);
    expect(d.destroy).not.toHaveBeenCalled();
  });
});


describe("GEN12K6 exact ready lease bypasses unrelated cold-start queue",()=>{
  const inputFor=()=>({ownerKey,request:healthySource,identity:healthyIdentity,
    authorize:vi.fn(async()=>undefined),driverFactory:vi.fn(()=>makeDriver().driver)});
  async function holdQueue() {
    let release!:()=>void;
    const blocked=sharedPreviewStartCoordinator.run(()=>new Promise<void>(resolve=>{release=resolve;}));
    await vi.waitFor(()=>expect(release).toBeTypeOf("function"));
    return async()=>{release();await blocked;};
  }
  it("reattaches an exact ready lease with fresh authority and health without entering the blocked queue",async()=>{
    const input=inputFor();const first=await startAdmittedTanstackDevelopmentPreview(input);
    input.authorize.mockClear();input.driverFactory.mockClear();
    vi.mocked(fetchNativeApplicationHttpInsideSandbox).mockClear();
    const finish=await holdQueue();const telemetry=previewObservability.beginNativeStartup();
    let completed=false;
    const pending=startAdmittedTanstackDevelopmentPreview({...input,telemetry}).then(value=>{completed=true;return value;});
    // Attach a rejection handler immediately; a regression must not leave the
    // queue occupied for its full production wait budget.
    void pending.catch(()=>undefined);
    try {
      await vi.waitFor(()=>expect(completed).toBe(true));
      expect(await pending).toEqual(first);
      expect(input.authorize).toHaveBeenCalledTimes(2);
      expect(fetchNativeApplicationHttpInsideSandbox).toHaveBeenCalledOnce();
      expect(input.driverFactory).not.toHaveBeenCalled();
      expect(sharedPreviewStartCoordinator.snapshot().waiting).toBe(0);
      expect(telemetry.snapshot().stages.queue_wait).toEqual({outcome:"skipped",reason:"cache_hit"});
    } finally {telemetry.finish(completed?"ok":"error");await finish();await pending.catch(()=>undefined);}
  });
  it("never bypasses the queue for a changed revision",async()=>{
    const input=inputFor();await startAdmittedTanstackDevelopmentPreview(input);
    const next={...healthySource,sourceVersion:healthySource.sourceVersion+1};
    const finish=await holdQueue();
    const pending=startAdmittedTanstackDevelopmentPreview({...input,request:next,identity:createTanstackPreviewIdentity(next,healthyIdentity.runtimeImageId)});
    try {await vi.waitFor(()=>expect(sharedPreviewStartCoordinator.snapshot().waiting).toBe(1));}
    finally {await finish();await pending;}
  });
  it("rejects a project drain before probing even a ready lease",async()=>{
    const input=inputFor();const first=await startAdmittedTanstackDevelopmentPreview(input);
    const drain=sharedPreviewProjectDrains.beginDrain(input.ownerKey,input.request.buildProjectId);
    const finish=await holdQueue();input.authorize.mockClear();
    try {
      await expect(startAdmittedTanstackDevelopmentPreview(input)).rejects.toThrow("Project deletion in progress");
      expect(input.authorize).not.toHaveBeenCalled();
      expect(sharedFullStackPreviews.get(first.previewId)).not.toBeNull();
    } finally {sharedPreviewProjectDrains.releaseDrain(input.ownerKey,input.request.buildProjectId,drain);await finish();}
  });
  it("denies a ready reattachment if maintenance closes during the final authority check",async()=>{
    const input=inputFor();const first=await startAdmittedTanstackDevelopmentPreview(input);
    const finish=await holdQueue();let calls=0;
    try {
      await expect(startAdmittedTanstackDevelopmentPreview({...input,authorize:async()=>{if(++calls===2)unlinkSync(admission.marker);}})).rejects.toThrow();
      expect(calls).toBe(2);expect(sharedFullStackPreviews.get(first.previewId)).not.toBeNull();
    } finally {await finish();}
  });
  it("never releases a lease that closes during the final authority check",async()=>{
    const input=inputFor();const first=await startAdmittedTanstackDevelopmentPreview(input);
    const finish=await holdQueue();let calls=0;
    try {
      await expect(startAdmittedTanstackDevelopmentPreview({...input,authorize:async()=>{if(++calls===2)await sharedFullStackPreviews.close(first.previewId);}})).rejects.toThrow("identity changed");
      expect(calls).toBe(2);expect(sharedFullStackPreviews.get(first.previewId)).toBeNull();
      expect(input.driverFactory).toHaveBeenCalledOnce();
    } finally {await finish();}
  });
});


describe("authorized exact-byte working preview promotion",()=>{
  it.each(["oj","vite"] as const)("retains the %s runtime and fences the old working cursor",async(toolchain)=>{
    const firstDriver=makeDriver(),secondDriver=makeDriver();
    const working={...healthySource,sourceVersion:1000000001};
    const saved={...working,sourceVersion:8};
    const exact=createTanstackPreviewIdentity(working,identity.runtimeImageId,toolchain);
    const first=await startAdmittedTanstackDevelopmentPreview({ownerKey,request:working,identity:exact,
      authorize:async()=>undefined,driverFactory:()=>firstDriver.driver});
    const old=sharedFullStackPreviews.get(first.previewId)!;
    const authorize=vi.fn(async()=>undefined),factory=vi.fn(()=>secondDriver.driver);
    const second=await startAdmittedTanstackDevelopmentPreview({ownerKey,request:saved,identity:exact,authorize,driverFactory:factory});
    expect(second).toMatchObject({previewId:first.previewId,sourceVersion:8,basePath:first.basePath});
    const current=sharedFullStackPreviews.get(first.previewId)!;
    expect(current.containerId).toBe(old.containerId);expect(current.createdAt).toBe(old.createdAt);
    expect(trustedTanstackDevelopmentSources.resolve(old)).toBeNull();
    expect(trustedTanstackDevelopmentSources.resolve(current)).toMatchObject(saved);
    expect(trustedTanstackDevelopmentWorkspaces.resolve(current)?.sourceVersion).toBe(8);
    expect(()=>sharedFullStackPreviews.assertDevelopmentReadOpen({previewId:first.previewId,ownerKey,buildProjectId:"project",sourceVersion:working.sourceVersion})).toThrow();
    expect(sharedFullStackPreviews.assertDevelopmentReadOpen({previewId:first.previewId,ownerKey,buildProjectId:"project",sourceVersion:8})).toBe(current);
    expect(authorize).toHaveBeenCalledTimes(2);expect(factory).not.toHaveBeenCalled();expect(firstDriver.destroy).not.toHaveBeenCalled();
    expect(sharedFullStackPreviews.count()).toBe(1);
  });
  it("does not promote if fresh saved authority is revoked after health",async()=>{
    const d=makeDriver(),working={...healthySource,sourceVersion:1000000001},saved={...working,sourceVersion:8};
    const exact=createTanstackPreviewIdentity(working,identity.runtimeImageId);
    const first=await startAdmittedTanstackDevelopmentPreview({ownerKey,request:working,identity:exact,authorize:async()=>undefined,driverFactory:()=>d.driver});
    let calls=0;
    await expect(startAdmittedTanstackDevelopmentPreview({ownerKey,request:saved,identity:exact,
      authorize:async()=>{if(++calls===2)throw Error("saved authority revoked");},driverFactory:()=>makeDriver().driver})).rejects.toThrow("saved authority revoked");
    expect(sharedFullStackPreviews.get(first.previewId)?.sourceVersion).toBe(working.sourceVersion);
    expect(d.destroy).not.toHaveBeenCalled();
  });
  it("uses the normal replacement path when the saved source differs",async()=>{
    const d=makeDriver(),working={...healthySource,sourceVersion:1000000001};
    const saved={...working,sourceVersion:8,files:[...working.files,{path:"src/new.ts",content:"export const x=1;"}]};
    const first=await startAdmittedTanstackDevelopmentPreview({ownerKey,request:working,identity:createTanstackPreviewIdentity(working,identity.runtimeImageId),authorize:async()=>undefined,driverFactory:()=>d.driver});
    const second=await startAdmittedTanstackDevelopmentPreview({ownerKey,request:saved,identity:createTanstackPreviewIdentity(saved,identity.runtimeImageId),authorize:async()=>undefined,driverFactory:()=>makeDriver().driver});
    expect(second.previewId).not.toBe(first.previewId);expect(sharedFullStackPreviews.get(first.previewId)).toBeNull();expect(d.destroy).toHaveBeenCalledOnce();
  });
});
