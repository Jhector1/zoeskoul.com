import { describe, expect, it } from "vitest";
import { observeReleaseFlags, projectReleaseFlags, releaseFeatureFlags, validateFlagSnapshot } from "./releaseFeatureFlags";
const now = 1770000000000;
const flag = (name: string, env: Record<string, string>, mode = "production") => observeReleaseFlags("zoebuild", env, mode, now).flags.find(row => row.name === name);
describe("release flag inventory", () => {
  it("keeps every service/name unique and distinguishes exact 1 and true", () => {
    expect(new Set(releaseFeatureFlags.map(row => `${row.service}:${row.name}`)).size).toBe(releaseFeatureFlags.length);
    expect(flag("ZOEBUILD_MANAGED_R2_READS", {ZOEBUILD_MANAGED_R2_READS:"true"})).toMatchObject({configuration:"invalid",gate:"disabled"});
    expect(flag("ZOEBUILD_PREVIEW_AUTHORITY_ENABLED", {ZOEBUILD_PREVIEW_AUTHORITY_ENABLED:"1"})).toMatchObject({configuration:"invalid",gate:"disabled"});
    expect(flag("ZOEBUILD_MANAGED_R2_READS", {ZOEBUILD_MANAGED_R2_READS:"1"})).toMatchObject({gate:"enabled"});
  });
  it("reports safe defaults, invalid values and local-only guards", () => {
    expect(flag("ZOEBUILD_PUBLISH_ENABLED", {}, "development")).toMatchObject({configuration:"unset",gate:"enabled"});
    expect(flag("ZOEBUILD_PUBLISH_ENABLED", {})).toMatchObject({configuration:"unset",gate:"disabled"});
    expect(flag("ZOEBUILD_VIDEO_PILOT_ENABLED", {ZOEBUILD_VIDEO_PILOT_ENABLED:"1"})).toMatchObject({configuration:"enabled",gate:"blocked"});
    expect(observeReleaseFlags("runner", {}, "production", now).flags.find(row => row.name === "RUNNER_DISABLE_NETWORK")).toMatchObject({configuration:"unset",gate:"enabled"});
  });
  it("redacts arbitrary input, scope identifiers and secrets", () => {
    const secret = "do-not-return-this-fixture";
    const sample = observeReleaseFlags("zoebuild", {ZOEBUILD_MEDIA_PILOT_OWNER_ID:secret, ZOEBUILD_MANAGED_R2_READS:secret, RUNNER_SHARED_SECRET:secret}, "development", now);
    expect(JSON.stringify(sample)).not.toContain(secret);
    expect(sample.flags.find(row => row.name === "ZOEBUILD_MEDIA_PILOT_OWNER_ID")).toMatchObject({gate:"scoped"});
    expect(projectReleaseFlags({zoebuild:{...sample, secret}}, now).map(row => row.name)).not.toContain("RUNNER_SHARED_SECRET");
  });
  it("rejects stale, future, mixed-service, duplicate and incomplete snapshots", () => {
    const sample = observeReleaseFlags("runner", {}, "production", now);
    for (const raw of [{...sample, observedAt:now-60001}, {...sample, observedAt:now+10001}, {...sample, service:"zoebuild"}, {...sample, flags:[sample.flags[0],...sample.flags.slice(0,-1)]}, {...sample, flags:sample.flags.slice(1)}]) {
      expect(validateFlagSnapshot("runner", raw, now)).toBeNull();
    }
    const rows = projectReleaseFlags({runner:sample}, now);
    expect(rows.filter(row=>row.service==="zoebuild").every(row=>row.gate==="unknown")).toBe(true);
    expect(rows.find(row=>row.service==="workflow")?.configuration).toBe("unobserved");
  });
  it("projects only known fields and rejects unknown flag states", () => {
    const sample = observeReleaseFlags("runner", {}, "production", now);
    const flags = sample.flags.map(row => ({...row, arbitrarySecret:"hidden"}));
    expect(JSON.stringify(projectReleaseFlags({runner:{...sample, flags}}, now))).not.toContain("hidden");
    expect(validateFlagSnapshot("runner", {...sample, flags:flags.map(row=>({...row,gate:"invented"}))}, now)).toBeNull();
  });
});
