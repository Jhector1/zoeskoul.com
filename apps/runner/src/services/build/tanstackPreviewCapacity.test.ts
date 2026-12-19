import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../../lib/env.js";
import { reserveSessionSlot } from "../sessions/sessionStore.js";
import { ZoeBuildPreviewOwnerLimitError } from "./zoeBuildPreviewCapacity.js";
import { sharedFullStackPreviews } from "./sharedPreviewRegistry.js";
import { previewCapacityWaitQueue, previewOwnerLimit, previewOwnerUsage, reclaimTanstackPreviewCapacity, reserveTanstackPreviewCapacity } from "./tanstackPreviewCapacity.js";

const identity={sourceFingerprint:"source",dependencyFingerprint:"dependencies",
  runtimeImageId:`sha256:${"a".repeat(64)}`,fingerprint:"identity"} as const;

let number = 0;
function addLease(ownerKey: string, buildProjectId: string, ageMs: number,
                  close: () => Promise<void> = async () => {}) {
  const now = Date.now();
  const id = `p3b7d6_${++number}`;
  sharedFullStackPreviews.register({
    id, ownerKey, buildProjectId, sourceVersion: 1, identity,
    containerId: `sandbox_${id}`, basePath: `/content/${id}/`,
    createdAt: now - ageMs, lastActivityAt: now - ageMs,
    close,
  });
  return id;
}
afterEach(async () => {
  for (const lease of sharedFullStackPreviews.list()) await sharedFullStackPreviews.close(lease.id);
  sharedFullStackPreviews.resetForTests();
  previewCapacityWaitQueue.resetForTests();
  vi.unstubAllEnvs();
});

describe("P3B7D6 TanStack-only preview capacity", () => {
  it("holds the single preview slot during startup and releases it once", () => {
    const release = reserveTanstackPreviewCapacity("owner-d6-one","project");
    try {
      expect(() => reserveTanstackPreviewCapacity("owner-d6-two","project")).toThrow(/Runner is busy/);
    } finally { release(); release(); }
    expect(()=>reserveTanstackPreviewCapacity("owner-d6-three","project")).toThrow(/Runner is busy/);
    const next=reserveTanstackPreviewCapacity("owner-d6-two","project");next();
    const other = reserveTanstackPreviewCapacity("owner-d6-three","project");other();
  });

  it("keeps replacement of a verified retired lease within the existing slot budget",async()=>{
    const id=addLease("existing","p",1000);
    expect(()=>reserveTanstackPreviewCapacity("waiting","other")).toThrow(/Runner is busy/);
    expect(()=>reserveTanstackPreviewCapacity("existing","p",true)).toThrow(/Runner is busy/);
    await sharedFullStackPreviews.close(id);
    const release=reserveTanstackPreviewCapacity("existing","p",true);
    try {expect(()=>reserveTanstackPreviewCapacity("waiting","other")).toThrow(/Runner is busy/);}
    finally{release();}
    reserveTanstackPreviewCapacity("waiting","other")();
  });

  it("does not evict a different owner's recent sandbox", async () => {
    addLease("owner-d6-protected", "project-a", 2_000);
    await reclaimTanstackPreviewCapacity("owner-d6-requester", "project-b");
    expect(sharedFullStackPreviews.count()).toBe(1);
    expect(() => reserveTanstackPreviewCapacity("owner-d6-requester","project")).toThrow(/Runner is busy/);
  });

  it("never evicts the same owner's recent project", async () => {
    let closed = 0;
    addLease("owner-d6-navigation", "old-project", 1_000, async () => {closed++;});
    await reclaimTanstackPreviewCapacity("owner-d6-navigation", "new-project");
    expect(closed).toBe(0);
    expect(sharedFullStackPreviews.count()).toBe(1);
    expect(()=>reserveTanstackPreviewCapacity("owner-d6-navigation","project")).toThrow(/Runner is busy/);
  });

  it("admits two projects with a reviewed budget, without evicting the first",async()=>{
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_MEMORY_MIB","4096");
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_CPU_MILLIS","2000");
    addLease("owner-d6-multi","a",1000);
    await reclaimTanstackPreviewCapacity("owner-d6-multi","b");
    const release=reserveTanstackPreviewCapacity("owner-d6-multi","project");
    try {expect(sharedFullStackPreviews.count()).toBe(1);expect(()=>reserveTanstackPreviewCapacity("other","project")).toThrow(/Runner is busy/);}
    finally{release();}
  });
  it("enforces two per owner independently of a larger global budget, without eviction",async()=>{
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_MEMORY_MIB","8192");
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_CPU_MILLIS","4000");
    const oldGlobal=env.maxConcurrentGlobal,oldOwner=env.maxConcurrentPerActor;
    vi.stubEnv("RUNNER_MAX_CONCURRENT_PER_ACTOR","2");
    Object.assign(env,{maxConcurrentGlobal:4,maxConcurrentPerActor:2});
    const releases:(()=>void)[]=[];
    try {
      const close=vi.fn(async()=>{});
      const first=addLease("limit-a","a1",1000,close);
      releases.push(reserveTanstackPreviewCapacity("limit-a","a2"));
      expect(()=>reserveTanstackPreviewCapacity("limit-a","a3")).toThrow(ZoeBuildPreviewOwnerLimitError);
      releases.push(reserveTanstackPreviewCapacity("limit-b","b1"));
      releases.push(reserveTanstackPreviewCapacity("limit-b","b2"));
      expect(()=>reserveTanstackPreviewCapacity("limit-b","b3")).toThrow(ZoeBuildPreviewOwnerLimitError);
      expect(()=>reserveTanstackPreviewCapacity("limit-c","c1")).toThrow(/Runner is busy/);
      expect(close).not.toHaveBeenCalled();
      expect(sharedFullStackPreviews.get(first)).not.toBeNull();
      await sharedFullStackPreviews.close(first);
      expect(close).toHaveBeenCalledOnce();
      // The existing global queue is fair; the waiting owner can take the freed slot.
      const c=reserveTanstackPreviewCapacity("limit-c","c1");c();
      releases.push(reserveTanstackPreviewCapacity("limit-a","a3"));
    } finally {
      for(const release of releases)release();
      Object.assign(env,{maxConcurrentGlobal:oldGlobal,maxConcurrentPerActor:oldOwner});
    }
  });
  it("admits six independent owners with two previews each when twelve slots are reviewed",()=>{
    vi.stubEnv("RUNNER_MAX_CONCURRENT_PER_ACTOR","2");
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_MEMORY_MIB","12288");
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_CPU_MILLIS","12000");
    const old={maxConcurrentGlobal:env.maxConcurrentGlobal,maxConcurrentPerActor:env.maxConcurrentPerActor,
      previewInstallMemoryLimitBytes:env.previewInstallMemoryLimitBytes,buildMemoryLimitBytes:env.buildMemoryLimitBytes,
      buildCpuQuota:env.buildCpuQuota};
    Object.assign(env,{maxConcurrentGlobal:13,maxConcurrentPerActor:2,previewInstallMemoryLimitBytes:1024**3,
      buildMemoryLimitBytes:1024**3,buildCpuQuota:100000});
    const releases:(()=>void)[]=[];
    try{
      for(let i=0;i<6;i++){
        const owner=`scale-owner-${i}`;
        expect(previewOwnerUsage(owner).pendingStarts).toBe(0);
        releases.push(reserveTanstackPreviewCapacity(owner,"one"),reserveTanstackPreviewCapacity(owner,"two"));
        expect(previewOwnerUsage(owner).pendingStarts).toBe(2);
        expect(()=>reserveTanstackPreviewCapacity(owner,"three")).toThrow(ZoeBuildPreviewOwnerLimitError);
      }
      expect(previewOwnerUsage("scale-owner-6").pendingStarts).toBe(0);
      expect(()=>reserveTanstackPreviewCapacity("scale-owner-6","first")).toThrow(/Runner is busy/);
      releases[0]();
      releases.push(reserveTanstackPreviewCapacity("scale-owner-6","first"));
    }finally{
      for(const release of releases)release();
      Object.assign(env,old);
    }
  });
  it("defaults to two when the operator has not configured an explicit actor limit",()=>{
    vi.stubEnv("RUNNER_MAX_CONCURRENT_PER_ACTOR",undefined);
    const oldOwner=env.maxConcurrentPerActor;
    Object.assign(env,{maxConcurrentPerActor:4});
    try {
      addLease("owner-cap","one",1000);
      addLease("owner-cap","two",1000);
      expect(()=>reserveTanstackPreviewCapacity("owner-cap","three")).toThrow(ZoeBuildPreviewOwnerLimitError);
    } finally {Object.assign(env,{maxConcurrentPerActor:oldOwner});}
  });
  it("honors the configured limit of three per owner, with independent pending and live usage",async()=>{
    vi.stubEnv("RUNNER_MAX_CONCURRENT_PER_ACTOR","3");
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_MEMORY_MIB","12288");
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_CPU_MILLIS","6000");
    const oldGlobal=env.maxConcurrentGlobal,oldOwner=env.maxConcurrentPerActor;
    Object.assign(env,{maxConcurrentGlobal:6,maxConcurrentPerActor:3});
    const releases:(()=>void)[]=[];
    try{
      expect(previewOwnerLimit()).toBe(3);
      const a=addLease("configured-a","one",1000);
      releases.push(reserveTanstackPreviewCapacity("configured-a","two"));
      releases.push(reserveTanstackPreviewCapacity("configured-a","three"));
      expect(previewOwnerUsage("configured-a")).toEqual({limit:3,pendingStarts:2,otherSessions:0});
      expect(()=>reserveTanstackPreviewCapacity("configured-a","four")).toThrow(ZoeBuildPreviewOwnerLimitError);
      expect(previewOwnerUsage("configured-b")).toEqual({limit:3,pendingStarts:0,otherSessions:0});
      for(const p of ["one","two","three"])releases.push(reserveTanstackPreviewCapacity("configured-b",p));
      expect(()=>reserveTanstackPreviewCapacity("configured-b","four")).toThrow(ZoeBuildPreviewOwnerLimitError);
      await sharedFullStackPreviews.close(a);
      releases.push(reserveTanstackPreviewCapacity("configured-a","four"));
    }finally{
      for(const release of releases)release();
      Object.assign(env,{maxConcurrentGlobal:oldGlobal,maxConcurrentPerActor:oldOwner});
    }
  });
  it("classifies a shared actor limit before global pressure and removes the waiter",()=>{
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_MEMORY_MIB","2048");
    vi.stubEnv("RUNNER_PREVIEW_BUDGET_CPU_MILLIS","2000");
    const oldGlobal=env.maxConcurrentGlobal,oldOwner=env.maxConcurrentPerActor;
    Object.assign(env,{maxConcurrentGlobal:2,maxConcurrentPerActor:2});
    const releaseSession=reserveSessionSlot("mixed-owner");
    addLease("mixed-owner","first",1000);
    try {
      expect(()=>reserveTanstackPreviewCapacity("mixed-owner","second")).toThrow(ZoeBuildPreviewOwnerLimitError);
      expect(()=>reserveTanstackPreviewCapacity("foreign-owner","other")).toThrow(/Runner is busy/);
      expect(sharedFullStackPreviews.count()).toBe(1);
    } finally {
      releaseSession();
      Object.assign(env,{maxConcurrentGlobal:oldGlobal,maxConcurrentPerActor:oldOwner});
    }
  });

  it("reclaims an idle foreign preview only after the idle threshold", async () => {
    let closed = 0;
    addLease("owner-d6-idle", "stale-project", 601_000, async () => {closed++;});
    await reclaimTanstackPreviewCapacity("owner-d6-fresh", "new-project");
    expect(closed).toBe(1);
    const release = reserveTanstackPreviewCapacity("owner-d6-fresh","project");
    release();
  });

  it("fails closed when Docker teardown is unverified and retains capacity", async () => {
    let fail = true;
    const id = addLease("owner-d6-failed", "old-project", 601_000, async () => {
      if (fail) throw new Error("sandbox teardown incomplete");
    });
    try {
      await expect(reclaimTanstackPreviewCapacity("owner-d6-new", "new-project"))
        .rejects.toThrow("sandbox teardown incomplete");
      expect(sharedFullStackPreviews.get(id)).not.toBeNull();
      expect(() => reserveTanstackPreviewCapacity("owner-d6-new","project"))
        .toThrow(/Runner is busy/);
    } finally { fail = false; }
  });

  it("does not reclaim the matching project while a lease is active", async () => {
    const id = addLease("owner-d6-current", "same-project", 3_000);
    await reclaimTanstackPreviewCapacity("owner-d6-current", "same-project");
    expect(sharedFullStackPreviews.get(id)).not.toBeNull();
    expect(() => reserveTanstackPreviewCapacity("owner-d6-current","project")).toThrow(/Runner is busy/);
  });
});
