import { projectReleaseFlags } from "@zoeskoul/build-executor-contracts";
import { projectLocalHealthSnapshot } from "./localHealthSnapshot";

/** Only authenticated, fresh, allowlisted observations. Never a live preview or storage test. */
export function projectProductionZoeBuildHealth(raw: unknown, now = Date.now()) {
  const rows = projectReleaseFlags(raw, now);
  const base = projectLocalHealthSnapshot("zoebuild", null, now);
  const app = rows.some(row => row.service === "zoebuild" && row.observedAt !== null);
  const runner = rows.some(row => row.service === "runner" && row.observedAt !== null);
  const observed = rows.filter(row => row.observedAt !== null).map(row => row.observedAt!);
  const config = rows.filter(row => row.release !== "review" && ["zoebuild", "runner", "browser-build", "image-build"].includes(row.service)).map(row => ({
    label: `${row.service}: ${row.name}`,
    status: row.gate === "unknown" ? "not-checked" as const : row.configuration === "invalid" ? "fail" as const : row.gate === (row.release === "on" ? "enabled" : "disabled") ? "pass" as const : "fail" as const,
    detail: `Release target ${row.release}; configured ${row.configuration}; gate ${row.gate}. Configuration only.`,
  }));
  const checks = base.checks.map(check => check.label === "Runner" ? {
    label: check.label, status: runner ? "partial" as const : "unavailable" as const,
    detail: runner ? "Authenticated dedicated Runner flag report received. Image identity, admission, capacity and execution not verified." : "No fresh authenticated dedicated Runner report.",
  } : check);
  return {...base, environment: "production" as const, collection: app || runner ? "fresh" as const : "unavailable" as const,
    observedAt: observed.length ? new Date(Math.min(...observed)).toISOString() : null, checks, configuration: config,
    runtimeChecks: [{label: "Private application monitor", status: app ? "partial" as const : "unavailable" as const,
      detail: app ? "Authenticated application report received. Browser and preview acceptance remain untested." : "No fresh authenticated application report."}],
  };
}
