import { describe, expect, it } from "vitest";
import { isHealthScope, projectLocalHealthSnapshot } from "./localHealthSnapshot";
const now = Date.parse("2026-11-27T21:30:00Z");
const ok = { ok: true, http: 200 };
const fixture = () => ({ schema: "zoeskoul.health-checkpoint.v2", environment: "local-development", observedAt: new Date(now).toISOString(),
  mac: { postgresTcp55432: true, zoebuildTcp3004: true, runnerIngressHttp: 200 },
  vm: { hostMatches: true, diskFreeBytes: 14, diskTotalBytes: 100, memory: { MemAvailableKiB: 3_000_000 }, dockerActive: true, authorityBridgeTcp33004: true, runnerIngressHttp: 200,
    recentStartupFailure: { stage: "readiness", category: "readiness_failed" },
    runners: [{name: "zoebuild-runner-runner-1", running: true, probe: { pool: "zoebuild", publicHealth: ok, authenticatedHealth: ok, authorityConfigured: true, authorityUrlConfigured: true, developmentStartEnabled: true, workerVerificationEnabled: true } },
    {name: "zoeskoul-learning-runner-1", running: true, probe: {pool:"zoeskoul-learning",publicHealth:ok,authenticatedHealth:ok}}] } });
describe("local health snapshot projection", () => {
  it("reports narrow health checks without claiming readiness", () => {
    const result = projectLocalHealthSnapshot("zoebuild",fixture(),now);
    expect(result.collection).toBe("fresh");
    expect(result.checks.map(c=>c.status)).toEqual(["partial","partial","partial","not-checked","partial","not-checked","not-checked"]);
    expect(result.recentStartupFailure).toEqual({stage:"readiness",category:"readiness_failed"});
  });
  it("separates learning and build", () => {
    const f=fixture(); f.vm.runners[0].running=false;
    expect(projectLocalHealthSnapshot("zoebuild",f,now).checks[0].status).toBe("fail");
    const result=projectLocalHealthSnapshot("zoelearning",f,now);
    expect(result.checks.map(c=>c.status)).toEqual(["partial","not-checked","not-checked","not-checked","not-checked"]);
    expect(result.recentStartupFailure).toBeNull();
  });
  it("marks stale snapshots as untested",()=>{
    const result=projectLocalHealthSnapshot("zoebuild",fixture(),now+180_001);
    expect(result.collection).toBe("stale");
    expect(result.checks.every(c=>c.status==="not-checked")).toBe(true);
    expect(result.recentStartupFailure).toBeNull();
  });
  it("rejects foreign environments and future dates",()=>{
    expect(projectLocalHealthSnapshot("platform",{...fixture(),environment:"production"},now).collection).toBe("unavailable");
    expect(projectLocalHealthSnapshot("platform",fixture(),now-10_000).collection).toBe("unavailable");
  });
  it("does not expose arbitrary snapshot data",()=>{
    const f=fixture(); f.vm.recentStartupFailure.category="secret-value";
    const result=projectLocalHealthSnapshot("zoebuild",{...f, secret:"secret-value"},now);
    expect(JSON.stringify(result)).not.toContain("secret-value");
    expect(result.recentStartupFailure).toBeNull();
  });
  it("reports disk warning without asserting capacity failure",()=>{
    const result=projectLocalHealthSnapshot("platform",fixture(),now);
    expect(result.checks[1].status).toBe("warning");
    expect(result.checks[1].detail).toContain("86% used");
  });
  it("keeps missing VM separate from verified MAC observations",()=>{
    const f={...fixture(),vm:null};
    expect(projectLocalHealthSnapshot("zoebuild",f,now).checks[0].status).toBe("unavailable");
    expect(projectLocalHealthSnapshot("platform",f,now).checks[0].status).toBe("partial");
  });
  it("accepts only known scopes",()=>{
    expect(isHealthScope("platform")).toBe(true);
    expect(isHealthScope("../../etc/passwd")).toBe(false);
  });
  const withReadiness = (readiness: unknown) => {
    const f = fixture();
    return { ...f, vm: { ...f.vm, runners: f.vm.runners.map(r => r.name === "zoebuild-runner-runner-1" ? { ...r, probe: { ...r.probe, previewReadiness: readiness } } : r) } };
  };
  it("reports effective gate drift and closed admission without asserting readiness", () => {
    const f = withReadiness({ flags: { startup: true, developmentStart: true, developmentRead: true, developmentUpdate: false, previewHmr: true, hmrGateway: true, dependencyApproval: true }, admissionOpen: false, authorityTransport: "reachable", queue: { admitted: 1, executing: 1, waiting: 0, limit: 3 } });
    const r = projectLocalHealthSnapshot("zoebuild", f, now);
    expect(r.configuration.find(c=>c.label==="TanStack startup gate")?.status).toBe("pass");
    expect(r.configuration.find(c=>c.label==="Development update gate")?.status).toBe("fail");
    expect(r.configuration.find(c=>c.label==="Runner admission gate")?.status).toBe("fail");
    expect(r.checks[2].status).toBe("fail");
    expect(r.checks[3].status).toBe("fail");
    expect(r.runtimeChecks[0].status).toBe("partial");
    expect(r.runtimeChecks[1].detail).toContain("1/3 admitted");
  });
  it("does not confuse inside-container TCP with authenticated source authority", () => {
    const f = withReadiness({ flags: { developmentRead:true, developmentUpdate:true, previewHmr:true, hmrGateway:true }, authorityTransport: "reachable" });
    const r = projectLocalHealthSnapshot("zoebuild", f, now);
    expect(r.checks[1].status).toBe("partial");
    expect(r.checks[3].status).toBe("partial");
    expect(r.runtimeChecks[0].detail).toContain("not tested");
    expect(r.configuration.find(c=>c.label==="TanStack startup gate")?.status).toBe("not-checked");
  });
  it("reports unreachable authority and saturated queue", () => {
    const r = projectLocalHealthSnapshot("zoebuild", withReadiness({ authorityTransport: "unreachable", queue: { admitted: 2, executing: 1, waiting: 1, limit: 2 } }), now);
    expect(r.checks[1].status).toBe("fail");
    expect(r.runtimeChecks[1].status).toBe("warning");
  });
  it("does not leak malformed or cross-application profile observations", () => {
    const f = withReadiness({flags:{startup:"secret-value"},authorityTransport:"secret-value",queue:{admitted:2,executing:3,waiting:0,limit:2}});
    const r = projectLocalHealthSnapshot("zoebuild",f,now);
    expect(JSON.stringify(r)).not.toContain("secret-value");
    expect(r.configuration[0].status).toBe("not-checked");
    expect(r.runtimeChecks[1].status).toBe("not-checked");
    for (const scope of ["platform","zoelearning"] as const) expect(projectLocalHealthSnapshot(scope,f,now).configuration).toEqual([]);
    expect(projectLocalHealthSnapshot("zoebuild",f,now+180_001).configuration).toEqual([]);
  });
  it("shows a historical startup failure in red without claiming current readiness",()=>{
    const f=fixture();
    const result=projectLocalHealthSnapshot("zoebuild",f,now);
    expect(result.runtimeChecks.find(c=>c.label==="Recent preview startup failure")).toMatchObject({status:"fail"});
    expect(result.checks[2].status).toBe("partial");
    expect(projectLocalHealthSnapshot("zoelearning",f,now).runtimeChecks).toEqual([]);
    expect(projectLocalHealthSnapshot("zoebuild",f,now+180_001).runtimeChecks).toEqual([]);
  });
});

describe("HEALTH2 VM capacity and Runner performance", () => {
  const GiB = 1024 ** 3;
  const sample = () => {
    const f = fixture();
    return {...f, vm: {...f.vm, diskFreeBytes: 10*GiB, diskTotalBytes: 100*GiB,
      memory: { MemAvailableKiB: 4*1024**2, MemTotalKiB: 8*1024**2, SwapFreeKiB: 2*1024**2, SwapTotalKiB: 4*1024**2 },
      hostCapacity: {logicalCpus:6,loadAverage:[1.99,2.21,3.79],inodesFree:900,inodesTotal:1000},
      runners: f.vm.runners.map(r => ({...r,probe:{...r.probe,capacity:{minFreeBytes:8*GiB,minFreePercent:10,buildMemoryMiB:1536,buildCpuQuota:200000,buildPids:96,installMemoryMiB:1024,workspace:{freeBytes:9*GiB,totalBytes:100*GiB,inodesFree:900,inodesTotal:1000}},performance:{startup:{started:4,active:0,succeeded:0,failed:4,cancelled:0},durations:{"native_start.stage.vite_readiness":{count:2,totalMs:100793.7,maxMs:60158.2},"arbitrary-secret":{count:1,totalMs:1,maxMs:1}}}}}))}};
  };
  it("uses workspace rather than VM root disk and the larger reserve", () => {
    const r = projectLocalHealthSnapshot("zoebuild",sample(),now);
    expect(r.capacityChecks.find(c=>c.label==="Runner workspace disk reserve")).toMatchObject({status:"fail"});
    expect(r.capacityChecks.find(c=>c.label==="Runner workspace disk reserve")?.detail).toContain("1.00 GiB below reserve");
    expect(r.capacityChecks.find(c=>c.label==="VM available RAM")?.detail).toContain("4.00 GiB available of 8.00 GiB");
    expect(r.performanceChecks.find(c=>c.label==="Native preview startups")?.status).toBe("warning");
    expect(r.performanceChecks.find(c=>c.label==="Vite readiness")?.detail).toContain("max 60.16 s");
    expect(JSON.stringify(r)).not.toContain("arbitrary-secret");
    expect(r.checks[2].status).toBe("partial");
  });
  it("does not project stale, foreign or cross-application metrics", () => {
    for(const r of [projectLocalHealthSnapshot("zoebuild",sample(),now+180001),projectLocalHealthSnapshot("zoelearning",sample(),now),projectLocalHealthSnapshot("platform",sample(),now),projectLocalHealthSnapshot("zoebuild",{...sample(),vm:null},now)]) {
      expect(r.capacityChecks).toEqual([]);expect(r.performanceChecks).toEqual([]);
    }
  });
  it("shows missing and malformed observations as unknown", () => {
    const f=sample(); f.vm.runners[0].probe.capacity.workspace.freeBytes=-1;
    f.vm.runners[0].probe.performance.durations["native_start.stage.vite_readiness"].maxMs=Infinity;
    const r=projectLocalHealthSnapshot("zoebuild",f,now);
    expect(r.capacityChecks.find(c=>c.label==="Runner workspace disk reserve")?.status).toBe("not-checked");
    expect(r.performanceChecks.find(c=>c.label==="Vite readiness")).toBeUndefined();
  });
});


describe("HEALTH2B1 metrics collection outcome", () => {
  const withOutcome = (outcome: unknown, performance: unknown = {}) => {
    const f = fixture();
    return {...f, vm:{...f.vm,runners:f.vm.runners.map(r=>({...r,probe:{...r.probe,performanceProbe:outcome,performance}}))}};
  };
  it("reports bounded collection errors without marking runtime readiness failed", () => {
    const r = projectLocalHealthSnapshot("zoebuild",withOutcome({status:"http-error",http:403,elapsedMs:4100}),now);
    const check = r.performanceChecks.find(c=>c.label==="Authenticated metrics collection");
    expect(check?.status).toBe("warning");
    expect(check?.detail).toContain("HTTP 403");
    expect(check?.detail).toContain("4.10 s");
    expect(r.checks[0].status).toBe("partial");
  });
  it("distinguishes metrics timeout from unavailable data", () => {
    const r=projectLocalHealthSnapshot("zoebuild",withOutcome({status:"timeout",elapsedMs:12001}),now);
    expect(r.performanceChecks[0].detail).toContain("12-second collection deadline");
    expect(r.performanceChecks[1].status).toBe("not-checked");
  });
  it("shows successful collection only with a valid observed counter", () => {
    const f=withOutcome({status:"available",elapsedMs:321},{startup:{started:0,active:0,succeeded:0,failed:0,cancelled:0}});
    expect(projectLocalHealthSnapshot("zoebuild",f,now).performanceChecks[0].status).toBe("partial");
    expect(projectLocalHealthSnapshot("zoebuild",withOutcome({status:"available"}),now).performanceChecks[0].status).toBe("not-checked");
    expect(projectLocalHealthSnapshot("zoebuild",f,now+180001).performanceChecks).toEqual([]);
    expect(projectLocalHealthSnapshot("zoelearning",f,now).performanceChecks).toEqual([]);
  });
  it("never exposes arbitrary error strings or malformed status codes", () => {
    const r=projectLocalHealthSnapshot("zoebuild",withOutcome({status:"http-error",http:"secret-value",elapsedMs:Infinity,error:"secret-value"}),now);
    expect(JSON.stringify(r)).not.toContain("secret-value");
    expect(projectLocalHealthSnapshot("zoebuild",withOutcome({status:"secret-value"}),now).performanceChecks[0].status).toBe("not-checked");
  });
});


describe("HEALTH2E2 infrastructure lifecycle", () => {
  const find = (raw: unknown, label: string) => projectLocalHealthSnapshot("zoebuild",raw,now).lifecycleChecks.find(c=>c.label===label);
  it("distinguishes a powered-off VM from a listening stale tunnel", () => {
    const f={...fixture(),vm:null,lifecycle:{virtualboxState:"poweroff",sshIdentity:"unavailable"},mac:{runnerTcp8080:true,runnerIngressHttp:null,zoebuildTcp3004:false}};
    expect(find(f,"VirtualBox development VM")?.detail).toContain("Powered off");
    expect(find(f,"Runner ingress tunnel")?.status).toBe("unavailable");
    expect(find(f,"Development VM SSH")?.status).toBe("unavailable");
  });
  it("distinguishes guest collection failure from SSH failure", () => {
    const f={...fixture(),vm:null,lifecycle:{virtualboxState:"running",sshIdentity:"verified"}};
    expect(find(f,"Development VM SSH")?.detail).toContain("guest health collection did not complete");
    expect(find(f,"Development VM SSH")?.status).toBe("warning");
  });
  it("locates a missing Mac tunnel when guest ingress is healthy", () => {
    const f={...fixture(),mac:{runnerTcp8080:false,runnerIngressHttp:null,zoebuildTcp3004:false}};
    expect(find(f,"Runner ingress tunnel")?.detail).toContain("Restore the ingress tunnel");
    expect(find(f,"Runner ingress tunnel")?.status).toBe("fail");
    expect(find(f,"ZoeBuild application port")?.status).toBe("warning");
  });
  it("does not interpret conflicting observations as confirmed VM state", () => {
    const f={...fixture(),lifecycle:{virtualboxState:"paused",sshIdentity:"verified"}};
    expect(find(f,"VirtualBox development VM")?.detail).toContain("state may have changed");
  });
  it("rejects arbitrary fields and suppresses stale and unrelated scope data", () => {
    const f={...fixture(),lifecycle:{virtualboxState:"secret-value",sshIdentity:"secret-value"}};
    expect(JSON.stringify(projectLocalHealthSnapshot("zoebuild",f,now))).not.toContain("secret-value");
    expect(projectLocalHealthSnapshot("zoebuild",f,now+180001).lifecycleChecks).toEqual([]);
    expect(projectLocalHealthSnapshot("zoelearning",f,now).lifecycleChecks).toEqual([]);
  });
});


describe("HEALTH2E3 recovery supervisor observation", () => {
  const sample = (status: unknown, stamp = now) => ({...fixture(), lifecycle:{recovery:{status, observedAt:new Date(stamp).toISOString(), raw:"secret-value"}}});
  const find = (raw: unknown) => projectLocalHealthSnapshot("zoebuild",raw,now).lifecycleChecks.find(c=>c.label==="Automatic ingress recovery");
  it("shows a verified ingress recovery without claiming preview readiness", () => {
    expect(find(sample("restored"))?.status).toBe("partial");
    expect(find(sample("restored"))?.detail).toContain("HTTP 200");
    expect(projectLocalHealthSnapshot("zoebuild",sample("restored"),now).checks[2].status).toBe("partial");
  });
  it("reports blocked and delegated states without claiming authority recovery", () => {
    expect(find(sample("listener-review"))?.status).toBe("warning");
    expect(find(sample("delegated-to-launcher"))?.detail).toContain("not independently verified");
  });
  it("rejects stale, future and arbitrary supervisor data", () => {
    expect(find(sample("restored",now-180001))?.status).toBe("not-checked");
    expect(find(sample("restored",now+5001))?.status).toBe("not-checked");
    expect(find(sample("secret-value"))?.status).toBe("not-checked");
    expect(JSON.stringify(projectLocalHealthSnapshot("zoebuild",sample("restored"),now))).not.toContain("secret-value");
    expect(projectLocalHealthSnapshot("zoelearning",sample("restored"),now).lifecycleChecks).toEqual([]);
  });
});


describe("HEALTH2C1B live Runner service resources", () => {
  const sample = (resources: unknown) => {
    const f = fixture();
    return {...f,vm:{...f.vm,hostPressure:{cpu:12.5,memory:0,io:null,private:"secret-value"},runners:f.vm.runners.map(r=>r.name === "zoebuild-runner-runner-1" ? {...r,resources} : r)}};
  };
  const resource = {status:"available",cpuPercent:150,cpuLimitCores:2,memoryBytes:900*1024**2,memoryLimitBytes:1024**3,pids:12,pidsLimit:96};
  const check = (f: unknown,label: string,scope: "zoebuild"|"zoelearning"|"platform"="zoebuild")=>projectLocalHealthSnapshot(scope,f,now).capacityChecks.find(c=>c.label===label);
  it("uses actual service usage and configured limits without confusing one-core percentage",()=>{
    expect(check(sample(resource),"Runner service CPU")?.detail).toContain("75.0% of configured limit");
    expect(check(sample(resource),"Runner service memory")?.status).toBe("warning");
    expect(check(sample(resource),"Runner service PIDs")?.detail).toContain("12 tasks");
  });
  it("does not infer quota from host memory or treat missing values as zero",()=>{
    const f=sample({...resource,memoryLimitBytes:null,cpuLimitCores:null,pids:null});
    expect(check(f,"Runner service memory")?.detail).toContain("No explicit quota observed");
    expect(check(f,"Runner service PIDs")?.status).toBe("not-checked");
  });
  it("isolates application pools and suppresses stale samples",()=>{
    const f=sample(resource);
    expect(check(f,"Runner service CPU","zoelearning")).toBeUndefined();
    expect(check(f,"Runner service CPU","platform")).toBeUndefined();
    expect(projectLocalHealthSnapshot("zoebuild",f,now+180001).capacityChecks).toEqual([]);
    f.vm.runners[0].probe.pool="zoeskoul-learning";
    expect(check(f,"Runner service CPU")).toBeUndefined();
    expect(check(f,"Runner service resource sample")?.status).toBe("not-checked");
  });
  it("reports stopped and invalid samples without claiming readiness",()=>{
    expect(check(sample({status:"stopped"}),"Runner service resource sample")?.status).toBe("unavailable");
    expect(check(sample({...resource,cpuPercent:-1,memoryBytes:Infinity,pids:2.5}),"Runner service CPU")?.status).toBe("not-checked");
    expect(check(sample({...resource,pids:2.5}),"Runner service PIDs")?.status).toBe("not-checked");
    expect(projectLocalHealthSnapshot("zoebuild",sample(resource),now).checks[0].status).toBe("partial");
  });
  it("projects shared host pressure only on platform and does not leak arbitrary fields",()=>{
    const f=sample({...resource,private:"secret-value"});
    expect(check(f,"VM CPU pressure","platform")?.status).toBe("warning");
    expect(check(f,"VM memory pressure","platform")?.detail).toContain("0.00%");
    expect(check(f,"VM I/O pressure","platform")?.status).toBe("not-checked");
    expect(check(f,"VM CPU pressure")).toBeUndefined();
    expect(JSON.stringify(projectLocalHealthSnapshot("platform",f,now))).not.toContain("secret-value");
    expect(JSON.stringify(projectLocalHealthSnapshot("zoebuild",f,now))).not.toContain("secret-value");
  });
});


describe("HEALTH2C1C executor inventory and shared lifecycle",()=>{
  const sample=(inventory:unknown)=>{const f=fixture();return {...f,vm:{...f.vm,runners:f.vm.runners.map(r=>r.name==="zoebuild-runner-runner-1"?{...r,workspaceInventory:inventory}:r)}}};
  const counts={status:"available",running:2,stopped:1,other:0,unclassified:1,secret:"private-value"};
  it("projects only scoped aggregate counts and never private fields",()=>{
    const f=sample(counts),r=projectLocalHealthSnapshot("zoebuild",f,now);
    expect(r.inventoryChecks[0].detail).toContain("2 running; 1 stopped");
    expect(r.inventoryChecks[1].status).toBe("warning");
    expect(JSON.stringify(r)).not.toContain("private-value");
    expect(projectLocalHealthSnapshot("zoelearning",f,now).inventoryChecks).toEqual([]);
    expect(projectLocalHealthSnapshot("platform",f,now).inventoryChecks).toEqual([]);
  });
  it("withholds invalid, stale, or mismatched pool counts",()=>{
    expect(projectLocalHealthSnapshot("zoebuild",sample({...counts,running:101}),now).inventoryChecks[0].status).toBe("not-checked");
    const f=sample(counts);f.vm.runners[0].probe.pool="zoeskoul-learning";
    expect(projectLocalHealthSnapshot("zoebuild",f,now).inventoryChecks[0].status).toBe("unavailable");
    expect(projectLocalHealthSnapshot("zoebuild",sample(counts),now+180001).inventoryChecks).toEqual([]);
    expect(projectLocalHealthSnapshot("zoebuild",sample({status:"scope-conflict"}),now).inventoryChecks[0].status).toBe("warning");
  });
  it("projects shared lifecycle on platform without ZoeBuild-specific ports",()=>{
    const r=projectLocalHealthSnapshot("platform",fixture(),now);
    expect(r.lifecycleChecks.some(c=>c.label==="Automatic ingress recovery")).toBe(true);
    expect(r.lifecycleChecks.some(c=>c.label==="ZoeBuild application port"||c.label==="Authority bridge port")).toBe(false);
    expect(projectLocalHealthSnapshot("zoelearning",fixture(),now).lifecycleChecks).toEqual([]);
  });
});
