"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { normalizeSupportedLocale } from "@zoeskoul/app-config";
import { merchantCopy, statusLabel } from "./merchantCopy";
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
  const locale = normalizeSupportedLocale(useParams<{ locale: string }>().locale);
  const text = merchantCopy[locale];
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
        if (!cancelled) setError(text.loadError);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, revision, text]);

  async function run(action: string, seller?: Seller, provider?: string) {
    if (!data || busy) return;
    if (action === "disconnect" && !window.confirm(text.confirm)) return;
    setBusy(true);
    setError("");
    try {
      const result = await call<{ url?: string }>({
        action,
        locale,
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
      setError(text.changeError);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.panel} aria-label={text.title}>
      <div className="zb-stripe-heading">
        <h3>
          {text.title}
          {data && " · " + text[data.environment]}
        </h3>
        <p>{text.intro}</p>
      </div>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={busy} style={{ border: 0, display: "grid", gap: 12, padding: 12 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {data?.providers.map((p) => (
            <button type="button" key={p} onClick={() => run(p === "moncash" ? "moncash" : "begin", undefined, p)}>
              {p === "moncash" ? text.moncash : p === "stripe" ? text.stripe : text.square}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setError("");
              setRevision((r) => r + 1);
            }}
          >
            {text.refresh}
          </button>
        </div>
        {data && data.providers.length === 0 && <p>{text.offline}</p>}
        {data && (!data.storeId || !data.deployments.length) ? (
          <p>{text.required}</p>
        ) : (
          data && (
            <label>
              {text.deployment}{" "}
              <select value={deployment} onChange={(e) => setDeployment(e.target.value)}>
                {data.deployments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {new Date(d.createdAt).toLocaleString(locale)} · {d.id.slice(-8)}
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
              <span>{statusLabel(locale, c.status)}</span>
              {c.status === "onboarding" && (
                <button type="button" onClick={() => run("onboard", c)}>
                  {text.finish}
                </button>
              )}
              {["active", "onboarding"].includes(c.status) && (
                <button type="button" onClick={() => run("health", c)}>
                  {text.check}
                </button>
              )}
              {grant ? (
                <button type="button" onClick={() => run("unbind", c)}>
                  {text.remove}
                  {grant.locationId ? " · " + grant.locationId : ""}
                </button>
              ) : (
                c.status === "active" &&
                data.storeId &&
                deployment && (
                  <>
                    {square && (
                      <select
                        aria-label={text.location}
                        value={locations[c.id] ?? ""}
                        onChange={(e) => setLocations({ ...locations, [c.id]: e.target.value })}
                      >
                        <option value="">{text.choose}</option>
                        {c.locations.map((l) => (
                          <option key={l}>{l}</option>
                        ))}
                      </select>
                    )}
                    <button type="button" disabled={square && !locations[c.id]} onClick={() => run("bind", c)}>
                      {text.grant}
                    </button>
                  </>
                )
              )}
              {c.status !== "revoked" && (
                <button type="button" onClick={() => run("disconnect", c)}>
                  {text.disconnect}
                </button>
              )}
            </div>
          );
        })}
      </fieldset>
    </section>
  );
}
