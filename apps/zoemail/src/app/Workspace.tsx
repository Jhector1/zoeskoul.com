"use client";
import { useState } from "react";
import type { Box, Call } from "./page";
import type { Composition } from "./dialogs";
import type { website } from "../applications";

import { Studio } from "./Studio";
import { Marketing, Domains } from "./Marketing";
import { Campaigns } from "./Campaigns";
export const sections = ["Campaigns", "Website", "Email Studio", "Subscribers", "Domains"] as const;
export type Section = (typeof sections)[number];
export type Tools = {
  call: Call;
  projectId: string;
  busy: boolean;
  run: <T>(task: () => Promise<T>, success?: string) => Promise<T | undefined>;
};
type History = Extract<Awaited<ReturnType<typeof website>>, { forms: unknown }>;
export function Workspace({
  section,
  boxes,
  call,
  compose,
}: {
  section: Section;
  boxes: Box[];
  call: Call;
  compose: (c: Composition) => void;
}) {
  const [project, set] = useState(""),
    [projectId, open] = useState(""),
    [message, show] = useState(""),
    [busy, working] = useState(false);
  const run: Tools["run"] = async (task, success = "") => {
    working(true);
    show("");
    try {
      const data = await task();
      show(success);
      return data;
    } catch (e) {
      show((e as Error).message);
      return undefined;
    } finally {
      working(false);
    }
  };
  const tools = { call, projectId, busy, run };
  return (
    <div className="settings modules">
      <form
        className="tools"
        onSubmit={(e) => {
          e.preventDefault();
          show("");
          open(project.trim());
        }}
      >
        <input
          aria-label="Project ID"
          placeholder="ZoeBuild project ID"
          required
          maxLength={128}
          value={project}
          onChange={(e) => set(e.target.value)}
        />
        <button className="primary" disabled={busy}>
          Open project
        </button>
      </form>
      <p role="status">{busy ? "Working…" : message}</p>
      {projectId && (
        <section key={projectId + section}>
          <h3>
            {projectId} / {section}
          </h3>
          {section === "Campaigns" && <Campaigns {...tools} />}
          {section === "Subscribers" && <Marketing {...tools} />}
          {section === "Domains" && <Domains {...tools} />}
          {section === "Email Studio" && <Studio {...tools} />}
          {section === "Website" && <Site {...tools} boxes={boxes} compose={compose} />}
        </section>
      )}
    </div>
  );
}
function Site({
  projectId,
  call,
  busy,
  run,
  boxes,
  compose,
}: Tools & { boxes: Box[]; compose: (c: Composition) => void }) {
  const [data, set] = useState<History>();
  const load = async () => set(await call<History>("form.list", { projectId }));
  return (
    <>
      <h2>Contact forms and notifications</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const fields = Object.fromEntries(new FormData(e.currentTarget));
          void run(async () => {
            await call("form.save", {
              ...fields,
              projectId,
              reply: !!fields.reply,
              acknowledge: !!fields.acknowledge,
            });
            await load();
          }, "Configuration saved.");
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Name and subject
            <input name="title" required maxLength={90} />
          </label>
          <label>
            Application event
            <select name="kind">
              {["inquiry", "appointment", "booking", "receipt", "registration", "notification"].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <label>
            Verified inquiry inbox
            <select required name="boxId">
              {boxes
                .filter((b) => b.permissions.includes("mail.manage"))
                .map((b) => (
                  <option value={b.id} key={b.id}>
                    {b.email}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Notification template
            <textarea name="template" defaultValue={"{{email}} wrote\n\n{{message}}"} />
          </label>
          <label className="check">
            <input type="checkbox" defaultChecked name="reply" />
            Reply to the visitor
          </label>
          <label className="check">
            <input type="checkbox" name="acknowledge" />
            Acknowledge inquiries
          </label>
          <button className="primary">Create configuration</button>
        </fieldset>
      </form>
      <button disabled={busy} onClick={() => run(load)}>
        Refresh forms and inquiries
      </button>
      {data && (
        <>
          {!data.forms.length && <p>No configured forms.</p>}
          {data.forms.map((f) => (
            <article key={f.id}>
              <strong>{f.title}</strong> · {f.kind}
              <p>
                SDK form ID <code>{f.id}</code>
              </p>
              {f.active ? (
                <button
                  onClick={() =>
                    run(async () => {
                      await call("form.disable", { projectId, formId: f.id });
                      await load();
                    })
                  }
                >
                  Disable
                </button>
              ) : (
                "Disabled"
              )}
            </article>
          ))}
          <h2>Recent submissions</h2>
          {!data.inquiries.length && <p>No submissions yet.</p>}
          {data.inquiries.map((i) => (
            <article key={i.eventId}>
              <strong>{i.form.title}</strong> · {new Date(i.createdAt).toLocaleString()}
              <p>{i.event.contact?.email}</p>
              <pre>{i.message}</pre>
              {i.event.deliveries.map((d) => (
                <p key={d.purpose}>
                  {d.purpose} · {d.status}
                </p>
              ))}
              {i.filename && (
                <button
                  onClick={() =>
                    run(async () =>
                      download(
                        await call<Blob>("inquiry.file", { projectId, eventId: i.eventId }),
                        i.filename!,
                      ),
                    )
                  }
                >
                  Scan and download {i.filename}
                </button>
              )}
              <button
                onClick={() =>
                  compose({
                    to: i.event.contact!.email,
                    boxId: i.form.boxId,
                    cc: "",
                    bcc: "",
                    subject: "Re: " + i.form.title,
                    body: "",
                  })
                }
              >
                Reply to visitor
              </button>
            </article>
          ))}
        </>
      )}
    </>
  );
}
export function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
