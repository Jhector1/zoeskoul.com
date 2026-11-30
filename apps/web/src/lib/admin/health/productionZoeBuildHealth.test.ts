import { describe, expect, it } from "vitest";
import { observeReleaseFlags } from "@zoeskoul/build-executor-contracts";
import { projectProductionZoeBuildHealth } from "./productionZoeBuildHealth";
const now = Date.parse("2026-11-29T23:00:00Z");
describe("production ZoeBuild health projection", () => {
  it("keeps missing monitors unknown, not healthy", () => {
    const report = projectProductionZoeBuildHealth(null, now);
    expect(report.environment).toBe("production");
    expect(report.collection).toBe("unavailable");
    expect(report.configuration.every(row => row.status === "not-checked")).toBe(true);
    expect(report.checks.every(row => row.status !== "pass")).toBe(true);
  });
  it("observes fresh app and runner independently without claiming preview readiness", () => {
    const app=observeReleaseFlags("zoebuild", {ZOEBUILD_MANAGED_R2_READS:"1"}, "production", now);
    const runner=observeReleaseFlags("runner", {}, "production", now-1000);
    const report=projectProductionZoeBuildHealth({zoebuild:app, runner, secret:"DO_NOT_LEAK"},now);
    expect(report.collection).toBe("fresh");
    expect(report.observedAt).toBe(new Date(now-1000).toISOString());
    expect(report.checks.find(row=>row.label==="Runner")?.status).toBe("partial");
    expect(report.checks.find(row=>row.label==="Live HMR")?.status).toBe("not-checked");
    expect(report.configuration.find(row=>row.label.endsWith(": ZOEBUILD_MANAGED_R2_READS"))?.status).toBe("pass");
    expect(JSON.stringify(report)).not.toContain("DO_NOT_LEAK");
  });
  it("rejects stale or malformed snapshots and identifies invalid configuration",()=>{
    const stale=observeReleaseFlags("runner",{},"production",now-61000);
    const app=observeReleaseFlags("zoebuild",{ZOEBUILD_MANAGED_R2_READS:"invalid"},"production",now);
    const report=projectProductionZoeBuildHealth({zoebuild:app,runner:stale},now);
    expect(report.checks.find(row=>row.label==="Runner")?.status).toBe("unavailable");
    expect(report.configuration.find(row=>row.label.endsWith(": ZOEBUILD_MANAGED_R2_READS"))?.status).toBe("fail");
  });
});
