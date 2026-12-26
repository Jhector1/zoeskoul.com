import * as authority from "./tanstackSavedSourceAuthorityClient.js";
import { env } from "../../lib/env.js";
import { ZoeBuildPreviewOwnerLimitError } from "./zoeBuildPreviewCapacity.js";
import { sharedPreviewStartCoordinator } from "./sharedPreviewRuntimeState.js";
import {previewCapacityWaitQueue} from "./tanstackPreviewCapacity.js";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {mkdtempSync,writeFileSync,unlinkSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import * as admission from "./zoebuildPreviewAdmission.js";
import { sharedFullStackPreviews } from "./sharedPreviewRegistry.js";
import { reuseAdmittedTanstackPreview, startAdmittedTanstackPreview, stopAdmittedTanstackPreview } from "./tanstackPreviewSharedLifecycle.js";
import { fetchTanstackHttpInsideSandbox } from "./tanstackPreviewDockerTransport.js";

vi.mock("./tanstackPreviewDockerTransport.js",()=>({
  fetchTanstackHttpInsideSandbox:vi.fn(),retireTanstackHttpWorker:vi.fn(async()=>undefined),
}));

// Run the real admission predicate against a per-test private marker.
// Do not depend on, create, or modify the live operator marker.
const realAdmit=admission.assertZoebuildPreviewAdmissionOpen;
let directory="",marker="";
beforeEach(()=>{
  directory=mkdtempSync(join(tmpdir(),"zoebuild-shared-admission-"));
  marker=join(directory,"open");
  writeFileSync(marker,"",{mode:0o600,flag:"wx"});
  vi.clearAllMocks();
  vi.spyOn(admission,"assertZoebuildPreviewAdmissionOpen")
    .mockImplementation(()=>realAdmit(marker));
});

const request={operation:"production-build" as const,protocolVersion:1 as const,
  buildProjectId:"project123",sourceVersion:4,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
  files:[{path:"package.json",content:"{}"}]};
const page={status:200,headers:{"content-type":"text/html"},
  bodyBase64:Buffer.from("<html><head></head><body>Ready</body></html>").toString("base64")};
const steps:string[]=[];
const identity={sourceFingerprint:"source",dependencyFingerprint:"dependencies",
  runtimeImageId:`sha256:${"a".repeat(64)}`,fingerprint:"identity"} as const;
const driver={prepare:async()=>{steps.push("prepare");return "/tmp/workspace";},
  launch:async()=>{steps.push("launch");return "container";},
  probe:async()=>page,
  destroy:async()=>{steps.push("destroy")},cleanup:async()=>{steps.push("cleanup")},
  now:()=>1,sleep:async()=>{},};
afterEach(async()=>{
  try {
    for(const lease of sharedFullStackPreviews.list()) await sharedFullStackPreviews.close(lease.id);
  } finally {
    sharedFullStackPreviews.resetForTests();previewCapacityWaitQueue.resetForTests(); steps.length=0;
    vi.restoreAllMocks();
    if(directory) rmSync(directory,{recursive:true,force:true});
    directory=marker="";
  }
});
describe("TanStack preview uses the shared Runner admission",()=>{
  it.each(["oj","vite"] as const)("preflights %s storage before workspace creation and releases rejected holds",async toolchain=>{
    vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");
    try{
      const report=vi.spyOn(authority,"reportPreviewStorage").mockRejectedValueOnce(Error("measurement unavailable")).mockResolvedValue(undefined);
      await expect(startAdmittedTanstackPreview({ownerKey:"owner",request,identity:{...identity,toolchain},authorize:async()=>{}})).rejects.toThrow();
      expect(report).toHaveBeenNthCalledWith(1,"owner",request,expect.objectContaining({pendingBytes:1024}),true);
      expect((await sharedFullStackPreviews.storageInventory("owner")).storage?.pendingBytes).toBe(0);
      expect(sharedFullStackPreviews.count()).toBe(0);
    }finally{vi.unstubAllEnvs();}
  });
  it("rejects a third project as owner-limited even when the startup queue is full",async()=>{
    const oldOwner=env.maxConcurrentPerActor;
    Object.assign(env,{maxConcurrentPerActor:2});
    const now=Date.now(),close=vi.fn(async()=>{});
    for(const id of ["first","second"])sharedFullStackPreviews.register({
      id,ownerKey:"owner",buildProjectId:id,sourceVersion:4,identity,
      containerId:id,basePath:`/content/${id}/`,createdAt:now,lastActivityAt:now,close,
    });
    let unblock!:()=>void;
    const blocked=new Promise<void>(resolve=>{unblock=resolve;});
    const queue=Array.from({length:8},()=>sharedPreviewStartCoordinator.run(()=>blocked));
    try{
      const authorize=vi.fn(async()=>{});
      await expect(startAdmittedTanstackPreview({ownerKey:"owner",request,identity,authorize,driverFactory:()=>driver}))
        .rejects.toThrow(ZoeBuildPreviewOwnerLimitError);
      expect(authorize).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
      expect(sharedFullStackPreviews.count()).toBe(2);
    }finally{
      unblock();await Promise.all(queue);Object.assign(env,{maxConcurrentPerActor:oldOwner});
    }
  });

  it("refuses new and queued starts and reuse while preserving cancellation",async()=>{
    const input={ownerKey:"owner",request,identity,authorize:async()=>{},driverFactory:()=>driver};
    const first=await startAdmittedTanstackPreview(input);
    const gate=vi.mocked(admission.assertZoebuildPreviewAdmissionOpen);
    unlinkSync(marker);
    await expect(startAdmittedTanstackPreview(input)).rejects.toThrow(admission.ZoebuildPreviewMaintenanceError);
    await expect(reuseAdmittedTanstackPreview(input)).rejects.toThrow(admission.ZoebuildPreviewMaintenanceError);
    // First check sees a valid marker; queued check sees its removal.
    writeFileSync(marker,"",{mode:0o600,flag:"wx"});
    gate.mockImplementationOnce(()=>{realAdmit(marker);unlinkSync(marker);});
    await expect(startAdmittedTanstackPreview(input)).rejects.toThrow(admission.ZoebuildPreviewMaintenanceError);
    expect(sharedFullStackPreviews.get(first.previewId)).not.toBeNull();
    expect(steps.filter(step=>step==="launch")).toHaveLength(1);
    await stopAdmittedTanstackPreview("owner",first.previewId);
    expect(sharedFullStackPreviews.count()).toBe(0);
  });
  it("refuses execution before server-verified source authorization",async()=>{
    await expect(startAdmittedTanstackPreview({ownerKey:"owner",request,identity,
      authorize:async()=>{throw Error("Unapproved dependencies")},driverFactory:()=>driver})).rejects.toThrow("Unapproved");
    expect(steps).toEqual([]);
  });
  it("accounts for a ready SSR server until verified teardown",async()=>{
    let mintedBase: string | null = null;
    const result=await startAdmittedTanstackPreview({ownerKey:"owner",request,identity,
      authorize:async()=>{},driverFactory:(_request, basePath)=>{ mintedBase = basePath;
        expect(sharedFullStackPreviews.count()).toBe(0); return driver; }});
    expect(mintedBase).toBe(result.basePath);
    expect(result.port).toBe(5173);
    expect(sharedFullStackPreviews.count()).toBe(1);
    await expect(stopAdmittedTanstackPreview("other",result.previewId)).rejects.toThrow("Forbidden");
    expect(sharedFullStackPreviews.count()).toBe(1);
    await stopAdmittedTanstackPreview("owner",result.previewId);
    expect(sharedFullStackPreviews.count()).toBe(0);
    expect(steps).toContain("destroy");
    expect(steps).toContain("cleanup");
  });
  it("does not start an older version over a live newer version",async()=>{
    const newer=await startAdmittedTanstackPreview({ownerKey:"owner",request,identity,
      authorize:async()=>{},driverFactory:()=>driver});
    await expect(startAdmittedTanstackPreview({ownerKey:"owner",
      request:{...request,sourceVersion:3},identity,
      authorize:async()=>{},driverFactory:()=>driver})).rejects.toThrow("stale");
    expect(sharedFullStackPreviews.get(newer.previewId)).not.toBeNull();
  });
  it("freshly health-checks and reuses the exact lease with zero new prepare or launch",async()=>{
    vi.mocked(fetchTanstackHttpInsideSandbox).mockResolvedValue(page);
    const first=await startAdmittedTanstackPreview({ownerKey:"owner",request,identity,
      authorize:async()=>{},driverFactory:()=>driver});
    const reused=await reuseAdmittedTanstackPreview({ownerKey:"owner",request,identity,
      authorize:async()=>{}});
    expect(reused?.previewId).toBe(first.previewId);
    expect(steps.filter(step=>step==="prepare")).toHaveLength(1);
    expect(steps.filter(step=>step==="launch")).toHaveLength(1);
    expect(fetchTanstackHttpInsideSandbox).toHaveBeenCalledTimes(1);
  });
});


describe("failed startup quarantine", () => {
  it("keeps a leaked container counted and non-routable until cleanup succeeds", async () => {
    let destroys = 0;
    const failingDriver = {
      ...driver,
      probe: async () => ({...page, status: 503}),
      now: (() => {let tick=0;return ()=>tick;})(),
      sleep: async () => {},
      destroy: async () => {destroys++;if (destroys < 3) throw Error("daemon unavailable");},
    };
    // Cancel immediately after launch to avoid the readiness timeout.
    const controller = new AbortController();
    const abortDriver = {...failingDriver, launch: async () => {
      controller.abort();return "container-orphan";
    }};
    await expect(startAdmittedTanstackPreview({ownerKey:"owner",request,identity,
      authorize:async()=>{},signal:controller.signal,driverFactory:()=>abortDriver}))
      .rejects.toThrow("reconciliation");
    expect(destroys).toBe(1);
    expect(sharedFullStackPreviews.count()).toBe(1);
    const orphan = sharedFullStackPreviews.list()[0];
    expect(orphan.basePath.startsWith("/quarantined/")).toBe(true);
    expect(orphan.containerId).toBe("container-orphan");
    await expect(sharedFullStackPreviews.close(orphan.id)).rejects.toThrow("incomplete");
    expect(sharedFullStackPreviews.count()).toBe(1);
    // Explicit verified recovery frees the slot, never startup failure alone.
    await sharedFullStackPreviews.close(orphan.id);
    expect(sharedFullStackPreviews.count()).toBe(0);
  });
});
