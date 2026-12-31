"use client";
import { useEffect, useState } from "react";
import type { Campaign, CampaignData as Data, Analytics } from "./types";
import type { Tools } from "./Workspace";
export function Campaigns({ call, projectId, run, busy, capabilities }: Tools) {
  const [data, set] = useState<Data>(),
    [stats, show] = useState<Record<string, Analytics>>({}),
    [edit, copy] = useState<Campaign>();
  const load = async () => {
    set(await call<Data>("campaign.list", { projectId }));
    show({});
  };
  useEffect(()=>{let active=true;queueMicrotask(()=>{if(active)void run(load);});return()=>{active=false;};},[projectId]);
  const act = (c: Campaign, op: string) => {
    if (
      ["approve", "schedule", "cancel"].includes(op) &&
      !confirm(
        op +
          " this campaign for " +
          c.selected.length +
          " selected addresses? Submitted messages cannot be recalled.",
      )
    )
      return;
    void run(async () => {
      const payload = {
        projectId,
        campaignId: c.id,
        artifact: c.artifact,
        approval: c.approval,
        confirm: op === "approve",
      };
      if (op === "analytics") {
        const a = await call<Analytics>("campaign.analytics", payload);
        show((v) => ({ ...v, [c.id]: a }));
        return;
      }
      await call("campaign." + op, payload);
      await load();
    });
  };
  return (
    <>
      <h2>Campaigns and delivery</h2>
      {capabilities && !capabilities.campaignDispatch && <p>Delivery is not enabled. Existing campaigns and reports remain available.</p>}
      <button className="primary" disabled={busy} onClick={() => run(load)}>
        Load campaigns and choices
      </button>
      {data && (
        <>
          {(!capabilities || capabilities.campaignDraft) && <form
            key={edit?.id ?? "new"}
            onSubmit={(e) => {
              e.preventDefault();
              const fields = Object.fromEntries(new FormData(e.currentTarget));
              void run(async () => {
                await call("campaign.create", {
                  ...fields,
                  projectId,
                  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  scheduledAt: new Date(String(fields.scheduledAt)).toISOString(),
                });
                copy(undefined);
                await load();
              }, "Draft created. Validate the recipient selection before approval.");
            }}
          >
            <fieldset disabled={busy}>
              <label>
                Design revision
                <select required name="designId" defaultValue={edit?.designId}>
                  <option value="">Choose a saved revision</option>
                  {data.designs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.subject} · {d.revision} · {d.hash.slice(0, 8)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Verified sender
                <select name="senderId" required defaultValue={edit?.senderId}>
                  {data.senders.map((s) => (
                    <option value={s.id} key={s.id}>
                      {s.email}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Audience
                <select name="audienceId" required defaultValue={edit?.audienceId}>
                  {data.audiences.map((a) => (
                    <option value={a.id} key={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Email contains
                <input name="filter" maxLength={120} defaultValue={edit?.filter} />
              </label>
              <label>
                Maximum recipients
                <input name="budget" type="number" min={1} max={500} required defaultValue={edit?.budget} />
              </label>
              <label>
                Send time · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                <input name="scheduledAt" type="datetime-local" required />
              </label>
              <button className="primary">{edit ? "Create revised draft" : "Create draft"}</button>
            </fieldset>
          </form>}
          {capabilities && !capabilities.campaignDraft && <p>Campaign creation requires Studio access, a verified sender and a sending allocation.</p>}
          <p>
            Include {"{{unsubscribe}}"} in the email. A revised draft requires its own approval. Cancel any
            earlier schedule separately.
          </p>
          {!data.campaigns.length && <p>No campaigns yet.</p>}
          {data.campaigns.map((c) => {
            const actions: Record<string, string[]> = {
              draft: ["validate", "cancel"],
              validated: ["approve", "cancel"],
              approved: ["schedule", "cancel"],
              scheduled: ["pause", "cancel"],
              queued: ["pause", "cancel"],
              sending: ["pause", "cancel"],
              paused: ["resume", "cancel"],
            };
            const a = stats[c.id],
              design = data.designs.find((d) => d.id === c.designId);
            return (
              <article key={c.id}>
                <strong>{design?.subject ?? c.designId}</strong> · {c.status}
                <p>
                  {new Date(c.scheduledAt).toLocaleString(undefined, { timeZone: c.timezone })} ·{" "}
                  {c.timezone}
                </p>
                <p>
                  From {data.senders.find((s) => s.id === c.senderId)?.email ?? "Verification required"} ·{" "}
                  {data.audiences.find((a) => a.id === c.audienceId)?.name} · {c.filter || "All members"}
                </p>
                <p>
                  {c.selected.length} selected · limit {c.budget} · revision {design?.revision} ·{" "}
                  {c.artifact.slice(0, 12)}
                </p>
                <div className="tools">
                  {(!capabilities || capabilities.campaignDraft) && <button onClick={() => copy(c)}>Revise</button>}
                  {[...(actions[c.status] ?? []), "analytics"].filter(op=>!capabilities || ["pause","cancel","analytics"].includes(op) || (op==="validate"?capabilities.campaignDraft:capabilities.campaignDispatch)).map((op) => (
                    <button disabled={busy} key={op} onClick={() => act(c, op)}>
                      {op}
                    </button>
                  ))}
                </div>
                {a && (
                  <>
                    <p>
                      {a.eligible} eligible now · {a.submitted} submitted · {a.accepted} accepted by
                      transport · {a.attempts} attempts · {a.withdrawals} unsubscribe events
                    </p>
                    <h3>Current outcomes</h3>
                    {Object.entries(a.counts).map(([k, n]) => (
                      <p key={k}>
                        {k} · {n}
                      </p>
                    ))}
                    <h3>Provider events</h3>
                    {Object.entries(a.events).map(([k, n]) => (
                      <p key={k}>
                        {k} · {n}
                      </p>
                    ))}
                    <p>
                      Acceptance does not confirm inbox placement. Image loads can include bots and privacy
                      proxies.
                    </p>
                  </>
                )}
              </article>
            );
          })}
        </>
      )}
    </>
  );
}
