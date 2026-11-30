import { AdminLink } from "@/app/navigation";
import { adminApplications } from "@/app/adminApplicationNavigation";
import type { AdminHealthScope } from "@/app/adminRoutes";
import { PageHeader, Panel } from "@/components/ui";
import { useEffect, useState } from "react";
import { adminApi } from "@/lib/adminApi";
import "./adminCenters.css";

export function AdminApplicationsPage() {
  return (
    <main className="admin-app-launcher">
      <header className="admin-launcher-brand">
        <div className="brand-mark" aria-hidden="true">Z</div>
        <strong>ZoeSkoul Admin</strong>
      </header>
      <div className="admin-launcher-content">
        <PageHeader eyebrow="ZoeSkoul Admin" title="Applications"
          description="Choose a center to manage." />
        <section className="admin-launcher-grid" aria-label="Application entry points">
          {adminApplications.map(app => (
            <AdminLink key={app.id} className="admin-launcher-tile" href={app.href}>
              <span className="admin-launcher-tile-mark" aria-hidden="true">{app.id === "zoebuild" ? "B" : "L"}</span>
              <span className="admin-launcher-tile-title">{app.name}</span>
              <span className="admin-launcher-tile-description">{app.description}</span>
              <span className="admin-launcher-tile-action">Open center <span aria-hidden="true">→</span></span>
            </AdminLink>
          ))}
          <AdminLink className="admin-launcher-tile" href="/system">
            <span className="admin-launcher-tile-mark" aria-hidden="true">P</span>
            <span className="admin-launcher-tile-title">Platform Health</span>
            <span className="admin-launcher-tile-description">Shared infrastructure, services and platform readiness.</span>
            <span className="admin-launcher-tile-action">Open center <span aria-hidden="true">→</span></span>
          </AdminLink>
        </section>
      </div>
    </main>
  );
}

export function ZoeBuildOverview() {
  return (
    <div className="page-stack">
      <PageHeader eyebrow="Applications / ZoeBuild" title="ZoeBuild"
        description="Manage website-building infrastructure and application readiness." />
      <Panel title="Health Center" description="Preview, Runner, HMR, verification and media readiness.">
        <div className="list-stack">
          <AdminLink className="button button-primary" href="/zoebuild/health">Open Health Center</AdminLink>
          <p>Open the Health Center for the current observations and readiness checks.</p>
        </div>
      </Panel>
      <Panel title="Feature Flags" description="Read-only running configuration and build-time gates, separately from health checks.">
        <AdminLink className="button button-primary" href="/zoebuild/feature-flags">Open Feature Flags</AdminLink>
      </Panel>
      <AdminLink className="inline-link" href="/">All applications</AdminLink>
    </div>
  );
}

type HealthCheck = { label: string; status: "pass" | "partial" | "warning" | "fail" | "not-checked" | "unavailable"; detail: string };
type HealthReport = {
  scope: AdminHealthScope;
  environment: "local-development" | "production" | "unconfigured";
  observedAt: string | null;
  collection: "fresh" | "stale" | "unavailable";
  checks: HealthCheck[];
  configuration?: HealthCheck[];
  runtimeChecks?: HealthCheck[];
  capacityChecks?: HealthCheck[];
  lifecycleChecks?: HealthCheck[];
  inventoryChecks?: HealthCheck[];
  performanceChecks?: HealthCheck[];
  recentStartupFailure: { stage: string; category: string } | null;
};
const statusLabels = {
  pass: "Passed", partial: "Partial", warning: "Warning", fail: "Failed", "not-checked": "Not checked", unavailable: "Unavailable",
} as const;

function HealthCheckRows({ checks }: { checks: HealthCheck[] }) {
  return <div className="list-stack">
    {checks.map(check => (
      <div className="list-row" key={check.label}>
        <div><strong>{check.label}</strong><span>{check.detail}</span></div>
        <div className="row-end"><span className={`admin-health-status admin-health-${check.status}`}>{statusLabels[check.status] ?? "Unknown"}</span></div>
      </div>
    ))}
    {!checks.length ? <p>No readiness observations available.</p> : null}
  </div>;
}

export function AdminHealthPage({ scope, apiOrigin }: { scope: AdminHealthScope; apiOrigin: string }) {
  const app = adminApplications.find(item => item.id === scope);
  const name = app?.name ?? "Platform";
  const [report, setReport] = useState<HealthReport | null>(null);
  const [pending, setPending] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    let next: ReturnType<typeof setTimeout> | undefined;
    let current: AbortController | undefined;
    setReport(null);
    setUnavailable(false);
    async function poll() {
      const controller = new AbortController();
      current = controller;
      const deadline = setTimeout(() => controller.abort(), 10_000);
      if (active) setPending(true);
      try {
        const response = await adminApi(apiOrigin).raw(`/api/admin/health?scope=${scope}`, {
          method: "GET", cache: "no-store", signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw new Error("Health API unavailable");
        const result: HealthReport = await response.json();
        if (result.scope !== scope || !Array.isArray(result.checks) || !["fresh", "stale", "unavailable"].includes(result.collection) || !["local-development", "production", "unconfigured"].includes(result.environment)) throw new Error("Unexpected health response");
        if (active && !controller.signal.aborted) { setReport(result); setUnavailable(false); }
      } catch {
        if (active) { setReport(null); setUnavailable(true); }
      } finally {
        clearTimeout(deadline);
        if (active) { setPending(false); next = setTimeout(poll, 30_000); }
      }
    }
    void poll();
    return () => { active = false; current?.abort(); if (next) clearTimeout(next); };
  }, [scope, apiOrigin, refresh]);
  const current = report?.scope === scope ? report : null;
  // Never present a previous snapshot as current when the endpoint or collector fails.
  const visibleChecks = current?.checks ?? [];
  return (
    <div className="page-stack">
      <PageHeader eyebrow={`Applications / ${name}`} title={`${name} Health Center`}
        description="Infrastructure observations and application readiness are checked separately."
        actions={<button className="button button-secondary" type="button" disabled={pending} onClick={() => setRefresh(v => v + 1)}>{pending ? "Checking…" : "Refresh checks"}</button>} />
      <Panel title="Monitoring status" description={current?.environment === "local-development" ? "Local development" : current?.environment === "production" ? "Production — private service observations" : "Environment not connected"}>
        <p role="status">{unavailable ? "Health API unavailable. No current observations." : current?.collection === "fresh" ? "Recent collector snapshot. End-to-end readiness is not established by basic checks." : current?.collection === "stale" ? "Collector snapshot expired. Current health is unknown." : pending ? "Reading health observations…" : "No fresh collector snapshot is available."}</p>
        {current?.observedAt ? <p>Last observed: {new Date(current.observedAt).toLocaleString()}</p> : null}
      </Panel>
      {current?.collection === "fresh" && current.lifecycleChecks?.length ? <Panel title="Infrastructure lifecycle" description="VirtualBox state, guest SSH, ingress and application connectivity. Collector is read-only; separate local tunnel recovery status is reported here.">
        <HealthCheckRows checks={current.lifecycleChecks} />
      </Panel> : null}
      {current?.collection === "fresh" && current.capacityChecks?.length ? <Panel title="VM and Runner capacity" description="Shared development VM resources, workspace reserve and configured budgets. Capacity observations are not an admission guarantee.">
        <HealthCheckRows checks={current.capacityChecks} />
      </Panel> : null}
      {current?.collection === "fresh" && current.inventoryChecks?.length ? <Panel title="Executor workload inventory" description="Aggregate container counts from verified rootless execution pools. Counts are not unique workspaces or users.">
        <HealthCheckRows checks={current.inventoryChecks} />
      </Panel> : null}
      <Panel title="Readiness checks" description="Partial means only the listed infrastructure checks have passed.">
        <HealthCheckRows checks={visibleChecks} />
      </Panel>
      {current?.collection === "fresh" && current.configuration?.length ? <Panel title="Release configuration" description={current.environment === "production" ? "Effective settings compared with the frozen release targets. Passing flags do not prove runtime readiness." : "Effective settings compared with the local development profile. Passing flags do not prove runtime readiness."}>
        <HealthCheckRows checks={current.configuration} />
      </Panel> : null}
      {current?.collection === "fresh" && current.runtimeChecks?.length ? <Panel title="Runtime observations" description="Read-only transport and admission observations from the running service.">
        <HealthCheckRows checks={current.runtimeChecks} />
      </Panel> : null}
      {current?.collection === "fresh" && current.performanceChecks?.length ? <Panel title="Runner performance" description="Authenticated process-lifetime metrics. Counters reset with the Runner; durations may overlap and must not be added together.">
        <HealthCheckRows checks={current.performanceChecks} />
      </Panel> : null}
      {current?.recentStartupFailure ? <Panel title="Recent preview startup failure" description="Historical evidence from the last 20 minutes; not a current preview test.">
        <p>Stage: {current.recentStartupFailure.stage}</p>
        <p>Category: {current.recentStartupFailure.category}</p>
      </Panel> : null}
      <AdminLink className="inline-link" href={app?.href ?? "/"}>Back to {app?.name ?? "applications"}</AdminLink>
    </div>
  );
}
