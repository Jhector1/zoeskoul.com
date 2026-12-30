"use client";
import { useState } from "react";
import { download, type Tools } from "./Workspace";
import type { marketing } from "../marketing";
type Result = Awaited<ReturnType<typeof marketing>>;
type Audience = Extract<Result, { people: unknown }>;
type Senders = Extract<Result, unknown[]>;
export function Marketing({ projectId, call, busy, run }: Tools) {
  const [data, set] = useState<Audience>(),
    [audienceId, choose] = useState(""),
    [q, query] = useState(""),
    [csv, edit] = useState("email,evidence\n"),
    [page, turn] = useState(0);
  const load = async (index = 0) => {
    set(await call<Audience>("subscribers.list", { projectId, audienceId, q, page: index }));
    turn(index);
  };
  const mutate = (action: string, fields: Record<string, unknown>) =>
    run(async () => {
      await call(action, { ...fields, projectId, requestKey: crypto.randomUUID() });
      await load();
    }, "Saved.");
  return (
    <>
      <h2>Subscribers</h2>
      <form
        className="tools"
        onSubmit={(e) => {
          e.preventDefault();
          void mutate("audience.create", Object.fromEntries(new FormData(e.currentTarget)));
        }}
      >
        <input placeholder="Audience name" name="name" required />
        <input placeholder="Purpose, e.g. offers" name="purpose" pattern="[a-z][a-z0-9_-]*" required />
        <button disabled={busy}>Create audience</button>
      </form>
      <fieldset disabled={busy}>
        <select
          value={audienceId}
          onChange={(e) => {
            choose(e.target.value);
            turn(0);
          }}
        >
          <option value="">All contacts</option>
          {data?.audiences.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <input placeholder="Filter by email" value={q} onChange={(e) => query(e.target.value)} />
        <div className="tools">
          <button className="primary" onClick={() => run(() => load())}>
            Search and preview
          </button>
          <button
            onClick={() =>
              run(async () => {
                const result = await call<Audience>("subscribers.export", {
                  projectId,
                  q,
                  audienceId,
                  page,
                });
                download(new Blob([result.csv!], { type: "text/csv" }), "contacts.csv");
              })
            }
          >
            Export page
          </button>
        </div>
        <details>
          <summary>Import verified opt-ins</summary>
          <p>
            Choose an audience. Include the approved evidence reference for every email. Up to 100 rows.
          </p>
          <textarea value={csv} onChange={(e) => edit(e.target.value)} rows={5} />
          <button disabled={!audienceId} onClick={() => mutate("subscribers.import", { audienceId, csv })}>
            Import CSV
          </button>
        </details>
      </fieldset>
      {data && !data.people.length && <p>No matching contacts.</p>}
      {data?.people.map((p) => (
        <article key={p.id}>
          <strong>{p.email}</strong>
          <p>{p.blocks.map((b) => b.channel + " blocked").join(" · ")}</p>
          <details>
            <summary>Consent history</summary>
            {p.consents.map((v) => (
              <p key={v.evidenceRef}>
                {v.purpose} · {v.decision} · {new Date(v.createdAt).toLocaleDateString()} · {v.evidenceRef}
              </p>
            ))}
          </details>
          <div className="tools">
            {["unsubscribe", "block"].map((a) => (
              <button
                key={a}
                disabled={busy}
                onClick={() => {
                  if (confirm("Apply this preference to " + p.email + "?"))
                    void mutate("subscribers." + a, { email: p.email });
                }}
              >
                {a === "unsubscribe" ? "Unsubscribe marketing" : "Block transactional"}
              </button>
            ))}
          </div>
        </article>
      ))}
      {data && (
        <div className="tools">
          <button disabled={!page} onClick={() => run(() => load(page - 1))}>
            Previous
          </button>
          <button disabled={data.people.length < 100} onClick={() => run(() => load(page + 1))}>
            Next
          </button>
        </div>
      )}
    </>
  );
}
export function Domains({ projectId, call, busy, run }: Tools) {
  const [data, set] = useState<Senders>();
  const load = async () => set(await call<Senders>("sender.list", { projectId }));
  return (
    <>
      <h2>Sending domains</h2>
      <p>
        DNS changes may take up to 48 hours to fully propagate, and occasionally longer depending on your
        DNS provider. ZoeMail automatically checks your configuration and updates your domain status when
        verification succeeds.
      </p>
      <p>
        Use a dedicated marketing subdomain. Keep existing MX records. The DNS worker requires operator
        activation.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const fields = Object.fromEntries(new FormData(e.currentTarget));
          void run(async () => {
            await call("sender.add", { ...fields, projectId });
            await load();
          });
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Domain or URL
            <input name="domain" required />
          </label>
          <label>
            Sender address
            <input name="email" type="email" required />
          </label>
          <button className="primary">Register sender</button>
        </fieldset>
      </form>
      <button onClick={() => run(load)}>Show senders</button>
      {data && !data.length && <p>No registered senders.</p>}
      {data?.map((sender) => (
        <article key={sender.id}>
          <strong>{sender.email}</strong>
          <p>
            {sender.verifiedAt
              ? "Verified on " + new Date(sender.verifiedAt).toLocaleString()
              : "Awaiting verification"}
          </p>
          {sender.records.map((r) => (
            <div key={r.host}>
              <p>
                {r.host} · {r.type}
              </p>
              <code>{r.value || "Provider configuration required"}</code>
              <button
                disabled={!r.value}
                onClick={() => run(() => navigator.clipboard.writeText(r.value), "Copied.")}
              >
                Copy value
              </button>
            </div>
          ))}
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                await call("sender.check", { projectId, senderId: sender.id });
                await load();
              })
            }
          >
            Check now
          </button>
        </article>
      ))}
    </>
  );
}
