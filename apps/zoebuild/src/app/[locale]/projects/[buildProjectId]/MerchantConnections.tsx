"use client";

import { useEffect, useState } from "react";
import styles from "./StripeConnectionPanel.module.css";

type Seller = {
  id: string;
  provider: string;
  status: string;
  locations: string[];
  bindings: { deploymentId: string; locationId: string | null }[];
};
type Options = {
  environment: "test" | "live";
  providers: string[];
  storeId: string | null;
  deployments: { id: string; createdAt: string }[];
  connections: Seller[];
};
async function call<T>(command: object) {
  const response = await fetch("/api/payment/connections", {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!response.ok) throw Error("Unavailable");
  return response.json() as Promise<T>;
}

export default function MerchantConnections({ projectId }: { projectId: string }) {
  const [data, setData] = useState<Options>();
  const [deployment, setDeployment] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locations, setLocations] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    call<Options>({ action: "options", projectId })
      .then((result) => {
        if (!cancelled) {
          setData(result);
          setDeployment((previous) =>
            result.deployments.some((d) => d.id === previous) ? previous : (result.deployments[0]?.id ?? ""),
          );
        }
      })
      .catch(() => {
        if (!cancelled) setError("Could not load merchant accounts.");
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, revision]);

  async function run(action: string, seller?: Seller, provider?: string) {
    if (!data || busy) return;
    if (action === "disconnect" && !window.confirm("Disconnect this account from every linked store and project?"))
      return;
    setBusy(true);
    setError("");
    try {
      const result = await call<{ url?: string }>({
        action,
        provider,
        connectionId: seller?.id,
        locationId: seller ? locations[seller.id] : undefined,
        target: { projectId, storeId: data.storeId, deploymentId: deployment },
      });
      if (result.url) {
        const u = new URL(result.url);
        if (
          u.protocol !== "https:" ||
          u.username ||
          u.password ||
          !["connect.stripe.com", "connect.squareup.com", "connect.squareupsandbox.com"].includes(u.host)
        )
          throw Error("Unsafe redirect");
        window.location.assign(u.href);
      } else setRevision((v) => v + 1);
    } catch {
      setError("Could not confirm the change. Refresh the account status before trying again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.panel} aria-label="Merchant accounts">
      <div className="zb-stripe-heading">
        <h3>Merchant accounts{data?.environment === "test" ? " · Test" : data ? " · Live" : ""}</h3>
        <p>
          Choose which account can accept payments for this deployment. Access is granted separately for each
          project.
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={busy} style={{ border: 0, display: "grid", gap: 12, padding: 12 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {data?.providers.map((p) => (
            <button type="button" key={p} onClick={() => run(p === "moncash" ? "moncash" : "begin", undefined, p)}>
              {p === "moncash"
                ? "Verify MonCash credentials"
                : p === "stripe"
                  ? "Connect Stripe"
                  : "Connect Square"}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setError("");
              setRevision((r) => r + 1);
            }}
          >
            Refresh
          </button>
        </div>
        {data && data.providers.length === 0 && <p>Merchant connections are currently unavailable.</p>}
        {data && (!data.storeId || !data.deployments.length) ? (
          <p>An active store and a ready deployment are required to grant access.</p>
        ) : (
          data && (
            <label>
              Deployment{" "}
              <select value={deployment} onChange={(e) => setDeployment(e.target.value)}>
                {data.deployments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {new Date(d.createdAt).toLocaleString()} · {d.id.slice(-8)}
                  </option>
                ))}
              </select>
            </label>
          )
        )}
        {data?.connections.map((c) => {
          const grant = c.bindings.find((b) => b.deploymentId === deployment);
          const square = c.provider === "square";
          return (
            <div key={c.id} style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
              <strong>
                {c.provider} · {c.id.slice(-8)}
              </strong>
              <span>{c.status}</span>
              {c.status === "onboarding" && (
                <button type="button" onClick={() => run("onboard", c)}>
                  Finish onboarding
                </button>
              )}
              {["active", "onboarding"].includes(c.status) && (
                <button type="button" onClick={() => run("health", c)}>
                  Check status
                </button>
              )}
              {grant ? (
                <button type="button" onClick={() => run("unbind", c)}>
                  Remove access{grant.locationId ? " · " + grant.locationId : ""}
                </button>
              ) : (
                c.status === "active" &&
                data.storeId &&
                deployment && (
                  <>
                    {square && (
                      <select
                        aria-label="Square location"
                        value={locations[c.id] ?? ""}
                        onChange={(e) => setLocations({ ...locations, [c.id]: e.target.value })}
                      >
                        <option value="">Choose location</option>
                        {c.locations.map((l) => (
                          <option key={l}>{l}</option>
                        ))}
                      </select>
                    )}
                    <button type="button" disabled={square && !locations[c.id]} onClick={() => run("bind", c)}>
                      Grant access
                    </button>
                  </>
                )
              )}
              {c.status !== "revoked" && (
                <button type="button" onClick={() => run("disconnect", c)}>
                  Disconnect
                </button>
              )}
            </div>
          );
        })}
      </fieldset>
    </section>
  );
}
