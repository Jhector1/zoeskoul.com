import { describe, expect, it } from "vitest";
import {
  PREVIEW_OPERATION_TIMING_STAGES,
  PreviewObservability,
} from "./previewObservability.js";

describe("ZoeBuild preview observability", () => {
  it("uses a deterministic monotonic clock and exposes complete successful stages", () => {
    let now = 10;
    const metrics = new PreviewObservability(() => now);
    const trace = metrics.beginOperation({startKind:"cold",reuseCandidate:false});
    for (const stage of PREVIEW_OPERATION_TIMING_STAGES) {
      if (stage === "operation_total") continue;
      const end = trace.begin(stage);
      now += 2.25;
      end("ok");
    }
    now += 1;
    trace.finish("ok");
    const snapshot = trace.snapshot();
    for (const stage of PREVIEW_OPERATION_TIMING_STAGES) {
      expect(snapshot.stages[stage].outcome).toBe("ok");
      expect(snapshot.stages[stage].durationMs).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(snapshot.stages[stage].durationMs)).toBe(true);
    }
    expect(metrics.snapshot().operations).toMatchObject({active:0,started:1,succeeded:1});
  });

  it("marks skipped stages unavailable instead of recording misleading zeroes", () => {
    let now = 0;
    const metrics = new PreviewObservability(() => now);
    const trace = metrics.beginOperation({startKind:"restart",reuseCandidate:true});
    const endQueue = trace.begin("queue_wait");
    now = 4;
    endQueue("error");
    trace.finish("error");
    const snapshot = trace.snapshot();
    expect(snapshot.stages.queue_wait).toEqual({outcome:"error",durationMs:4});
    expect(snapshot.stages.workspace_create).toEqual({
      outcome:"unavailable",reason:"prior_stage_failed",
    });
    expect(snapshot.stages.workspace_create).not.toHaveProperty("durationMs");
    expect(metrics.snapshot().operations).toMatchObject({failed:1,reuseCandidates:1});
  });

  it("attributes each possible failing stage without populating later durations", () => {
    for (const failedStage of PREVIEW_OPERATION_TIMING_STAGES) {
      if (failedStage === "operation_total") continue;
      let now = 0;
      const metrics = new PreviewObservability(() => now);
      const trace = metrics.beginOperation({startKind:"cold",reuseCandidate:false});
      const end = trace.begin(failedStage);
      now = 3;
      end("error");
      trace.finish("error");
      const snapshot = trace.snapshot();
      expect(snapshot.stages[failedStage]).toEqual({outcome:"error",durationMs:3});
      for (const stage of PREVIEW_OPERATION_TIMING_STAGES) {
        if (stage === failedStage || stage === "operation_total") continue;
        expect(snapshot.stages[stage]).toEqual({
          outcome:"unavailable",reason:"prior_stage_failed",
        });
      }
    }
  });

  it("keeps concurrent operation timings isolated and clamps invalid elapsed values", () => {
    let now = 100;
    const metrics = new PreviewObservability(() => now);
    const first = metrics.beginOperation({startKind:"cold",reuseCandidate:false});
    const second = metrics.beginOperation({startKind:"restart",reuseCandidate:false});
    const endFirst = first.begin("queue_wait");
    now = 107;
    const endSecond = second.begin("queue_wait");
    now = 109;
    endSecond("ok");
    now = 110;
    endFirst("ok");
    first.finish("ok");
    now = -50;
    second.finish("cancelled");
    expect(first.snapshot().stages.queue_wait.durationMs).toBe(10);
    expect(second.snapshot().stages.queue_wait.durationMs).toBe(2);
    expect(second.snapshot().stages.operation_total.durationMs).toBe(0);
  });

  it("contains only bounded aggregate categories and no caller identities", () => {
    let now = 0;
    const metrics = new PreviewObservability(() => now);
    const trace = metrics.beginOperation({startKind:"cold",reuseCandidate:false});
    now = 100_000_000;
    trace.finish("ok");
    const serialized = JSON.stringify({trace:trace.snapshot(),metrics:metrics.snapshot()});
    expect(serialized).not.toContain("capability-secret");
    expect(serialized).not.toContain("project-");
    expect(trace.snapshot().stages.operation_total.durationMs).toBe(86_400_000);
  });

  it("records bounded dependency-layer outcomes without identity labels", () => {
    let now = 0;
    const metrics = new PreviewObservability(() => now);
    for (const outcome of ["hit", "miss", "rejected", "unavailable", "corrupt"] as const) {
      now += 1;
      metrics.recordDependencyLayerLookup(outcome, now, outcome === "hit" ? 0.5 : null);
    }
    metrics.recordDependencyLayerLease("acquire");
    metrics.recordDependencyLayerLease("release");
    metrics.recordDependencyLayerPublication("published", 4);
    metrics.recordDependencyLayerPublication("skipped", 2);
    metrics.recordDependencyLayerCleanup("evicted");
    metrics.recordDependencyLayerCleanup("failed");
    const snapshot = metrics.snapshot();
    expect(snapshot.dependencyLayers).toEqual({
      lookups: { hit:1, miss:1, rejected:1, unavailable:1, corrupt:1 },
      acquisitions:1,releases:1,publications:1,publicationSkipped:1,
      evictions:1,cleanupFailures:1,
    });
    expect(JSON.stringify(snapshot)).not.toContain("owner-a");
  });

  it("keeps native start counters and stage timings separate from immutable operations", () => {
    let now=0; const metrics=new PreviewObservability(()=>now);
    const native=metrics.beginNativeStartup();
    const workspace=native.begin("workspace_create"); now=7; workspace("ok");
    now=12; native.finish("ok"); native.finish("error");
    const failed=metrics.beginNativeStartup();now=15;failed.finish("error");
    const snapshot=metrics.snapshot();
    expect(snapshot.nativeStartup).toEqual({active:0,started:2,succeeded:1,failed:1,cancelled:0});
    expect(snapshot.operations.started).toBe(0);
    expect(snapshot.durations["native_start.stage.workspace_create"]).toEqual({count:1,totalMs:7,maxMs:7});
    expect(snapshot.durations["native_start.stage.operation_total"]).toEqual({count:2,totalMs:15,maxMs:12});
    expect(snapshot.durations["stage.workspace_create"]).toBeUndefined();
  });

  it("measures fixed startup details without masking errors or including identity", async () => {
    let now = 0;
    const metrics = new PreviewObservability(() => now);
    expect(await metrics.measureStartupDetail("dependency_copy", async () => {now = 7; return 42;})).toBe(42);
    const failure = new Error("private path");
    await expect(metrics.measureStartupDetail("workspace_reclaim", async () => {now = 10; throw failure;})).rejects.toBe(failure);
    expect(metrics.snapshot().durations).toMatchObject({
      "startup_detail.dependency_copy.ok": {count:1,totalMs:7,maxMs:7},
      "startup_detail.workspace_reclaim.error": {count:1,totalMs:3,maxMs:3},
    });
    expect(JSON.stringify(metrics.snapshot())).not.toContain("private path");
  });

  it("attributes private Prisma preparation and database readiness without leaking errors", async()=>{
    let now=0; const metrics=new PreviewObservability(()=>now);
    await metrics.measureStartupDetail("native_prisma_client_prepare",async()=>{now=21;});
    const failure=new Error("private database credential");
    await expect(metrics.measureStartupDetail("native_database_readiness",async()=>{now=28;throw failure;})).rejects.toBe(failure);
    expect(metrics.snapshot().durations).toMatchObject({
      "startup_detail.native_prisma_client_prepare.ok":{count:1,totalMs:21,maxMs:21},
      "startup_detail.native_database_readiness.error":{count:1,totalMs:7,maxMs:7},
    });
    expect(JSON.stringify(metrics.snapshot())).not.toContain("private database credential");
  });

  it("separates actual Docker exec creation from multiplexed transport requests",()=>{
    let now=0;const metrics=new PreviewObservability(()=>now);
    const endExec=metrics.beginDockerExec();now=2;endExec("ok");
    const readiness=metrics.beginTransportRequest("readiness");now=5;
    readiness("loopback_connection");
    const application=metrics.beginTransportRequest("application");now=8;application(null);
    expect(metrics.snapshot()).toMatchObject({
      dockerExec:{active:0,started:1,failed:0},
      transportRequests:{active:0,started:2,failed:1,readinessFailures:1,
        failureStages:{loopback_connection:1}},
    });
  });
  it("counts fixed development route failure categories without identity labels",()=>{
    const metrics=new PreviewObservability();
    metrics.recordDevelopmentRouteFailure("stale");
    metrics.recordDevelopmentRouteFailure("stale");
    metrics.recordDevelopmentRouteFailure("database");
    metrics.recordDevelopmentRouteFailure("transport");
    expect(metrics.snapshot().developmentRouteFailures).toEqual({stale:2,database:1,transport:1});
  });
});

it("attributes each elapsed millisecond once through nested, repeated and interrupted startup phases",()=>{
  let now=0;
  const trace=new PreviewObservability(()=>now).beginNativeStartup();
  now=2.4;trace.enter("source_authority");
  now=8;const finishQueue=trace.begin("queue_wait");
  now=14908;finishQueue("ok");trace.enter("source_recheck");
  now=15000;const health=trace.begin("reuse_health_check");
  now=15070;health("error");trace.enter("reuse_backoff");
  now=15320;trace.enter("source_recheck");
  now=15420;trace.begin("reuse_health_check");
  now=15440;trace.finish("error");
  const {phases,totalMs}=trace.attribution();
  expect(totalMs).toBe(15440);
  expect(phases.queue_wait?.ms).toBe(14900);
  expect(phases.reuse_health_check).toEqual({ms:90,visits:2});
  expect(phases.source_recheck?.ms).toBe(192);
  expect(Object.values(phases).reduce((n,s)=>n+s.ms,0)).toBe(totalMs);
});
