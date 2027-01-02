"use client";
import { useEffect, useState } from "react";
import type { Box, Call, ProjectChoice, WorkspaceCapabilities, Row, Letter, Data } from "./types";
import type { Composition } from "./dialogs";
import type { History, Campaign, Design } from "./types";

import { Studio } from "./Studio";
import { Marketing, Domains } from "./Marketing";
import { replyRecipients } from "./replyRecipients";
import { reviewProposal } from "@zoeskoul/platform-server/mail/sdk";
import { Campaigns } from "./Campaigns";
export const sections = [
  "Campaigns",
  "Website",
  "Email Studio",
  "Subscribers",
  "Domains",
  "Assistant",
  "Administration",
] as const;
export type Section = (typeof sections)[number];
export type Tools = {
  call: Call;
  projectId: string;
  busy: boolean;
  capabilities?: WorkspaceCapabilities;
  run: <T>(task: () => Promise<T>, success?: string) => Promise<T | undefined>;
};
export function Workspace({
  section,
  boxes,
  call,
  compose, fixedProjectId, proposal, onProposalConsumed, projects, moreProjects, capabilities, selectedProject, onProjectSelected, initialDraft, onDraftConsumed, onDesignReview,
}: {
  section: Section;
  boxes: Box[];
  call: Call;
  compose: (c: Composition) => void;
  fixedProjectId?:string; proposal?:string; onProposalConsumed?:()=>void;
  projects:ProjectChoice[];moreProjects?:boolean;capabilities?:WorkspaceCapabilities;
  selectedProject:string;onProjectSelected:(projectId:string)=>void;initialDraft?:Design;onDraftConsumed:()=>void;onDesignReview:(design:Design)=>void;
}) {
  const [message, show] = useState(""),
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
  const projectId=fixedProjectId??selectedProject;
  const tools = { call, projectId, busy, run, capabilities };
  const capability={Campaigns:"campaigns",Website:"forms","Email Studio":"studio",Subscribers:"subscribers",Domains:"domains",Assistant:"ai",Administration:"administration"} as const;
  const available=!capabilities || (section==="Assistant" && !!fixedProjectId) || capabilities[capability[section]];
  const title=projects.find(p=>p.id===projectId)?.title;
  return (
    <div className="settings modules">
      <div className="workspace-heading">
        <div><h1>{section}</h1><p>{fixedProjectId?"Current website · authorized business resources":"Your business workspace"}</p></div>
        {section!=="Administration" && !fixedProjectId && <label className="project-picker">
          Website project
          <select aria-label="Website project" value={selectedProject} disabled={busy || !projects.length} onChange={e=>{show("");onProjectSelected(e.target.value);}}>
            {!projects.length && <option value="">No connected websites</option>}
            {projects.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>}
      </div>
      {moreProjects && !fixedProjectId && <p>Showing the first 500 connected websites.</p>}
      <p role="status">{busy ? "Working…" : message}</p>
      {!available ? <div className="workspace-empty"><h2>Not enabled yet</h2><p>This capability requires business permission and runtime configuration. Other workspace tools remain available.</p></div>
      : section==="Administration" ? <Administration {...tools}/>
      : !projectId ? <div className="workspace-empty"><h2>Connect a website</h2><p>Open an owned website in ZoeBuild and connect its Mail workspace. Connected websites appear here automatically.</p></div>
      : <section key={projectId + section} aria-label={title??section}>
          {section === "Assistant" && <Assistant {...tools} compose={compose} boxes={boxes} embedded={!!fixedProjectId} initialProposal={proposal} onProposalConsumed={onProposalConsumed} onDesignReview={onDesignReview} />}
          {section === "Campaigns" && <Campaigns {...tools} />}
          {section === "Subscribers" && <Marketing {...tools} />}
          {section === "Domains" && <Domains {...tools} />}
          {section === "Email Studio" && <Studio {...tools} embedded={!!fixedProjectId} initialDraft={initialDraft} onDraftConsumed={onDraftConsumed} />}
          {section === "Website" && <Site {...tools} boxes={boxes} compose={compose} />}
        </section>
      }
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

function Administration({ busy, run, call }: Tools) {
  type Report = {
    usage: Record<string, number>;
    rights: string[];
    limits: { key: string; limit: string }[];
    scannerConfigured: boolean;
    retainedObjects?: { reserved: number; verified: number; unreferenced: number };
  };
  const [report, show] = useState<Report>();
  return (
    <>
      <h2>Business usage and security</h2>
      <button disabled={busy} onClick={() => run(async () => show(await call<Report>("administration")))}>
        Refresh usage
      </button>
      {report && (
        <>
          <p>
            Submission counts cover the last 24 hours. A dash indicates that no usage measurement is
            available here.
          </p>
          <table>
            <thead>
              <tr>
                <th>Resource</th>
                <th>Used</th>
                <th>Allowance</th>
              </tr>
            </thead>
            <tbody>
              {report.limits.map(({ key, limit }) => (
                <tr key={key}>
                  <td>{key}</td>
                  <td>{report.usage[key] ?? "—"}</td>
                  <td>{limit}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {report.retainedObjects && <>
            <h3>Private object reservations</h3>
            <p>{report.retainedObjects.reserved.toLocaleString()} bytes reserved · {report.retainedObjects.verified.toLocaleString()} bytes verified</p>
            <p>{report.retainedObjects.unreferenced.toLocaleString()} bytes awaiting reference or retention review. This is journal accounting, not a live bucket inventory.</p>
          </>}
          <h3>Your workspace permissions</h3>
          <p>{report.rights.join(" · ")}</p>
          <p>
            {report.scannerConfigured
              ? "Scanner configured. Each transfer needs a fresh clean result."
              : "Scanner unconfigured. Transfers blocked."}
          </p>
          <p>
            Local testing only. Review mailbox access in Connections. Sign out of Zoe apps to revoke the
            current browser session.
          </p>
        </>
      )}
    </>
  );
}
function Assistant({ projectId, call, run, busy, boxes, compose, capabilities, embedded, initialProposal, onProposalConsumed, onDesignReview }: Tools & { boxes: Box[];compose:(c:Composition)=>void;embedded?:boolean;initialProposal?:string;onProposalConsumed?:()=>void;onDesignReview:(design:Design)=>void }) {
  const [proposal, edit] = useState(initialProposal??""),
    [prompt, ask] = useState(""),
    [boxId, choose] = useState(""),
    [query, setQuery] = useState(""),
    [matches, setMatches] = useState<Row[]>([]),
    [target, selectTarget] = useState(""),
    [result, show] = useState("");
  useEffect(()=>{if(initialProposal){edit(initialProposal);onProposalConsumed?.();}},[initialProposal]);
  const search=async(q:string)=>{
    if(!boxId || !q.trim())throw Error("Choose an inbox and enter a search.");
    selectTarget(""); setMatches([]);
    const data=await call<Data>("list",{q,boxId});
    setMatches(data.letters.filter(row=>row.boxId===boxId && row.path!=="$local/drafts"));
    show(data.more?"Showing the first 40 matches. Refine your search.":data.letters.length?"":"No matches.");
  };
  const apply = async () => {
    const raw = JSON.parse(proposal);
    const { action, fields } = reviewProposal(raw.action, raw.fields);
    const payload: Record<string, unknown> = {
      ...fields,
      projectId,
      requestId: crypto.randomUUID(),
      requestKey: crypto.randomUUID(),
    };
    let detail = JSON.stringify(fields, null, 2);
    if(action.startsWith("mailbox.")){
      const box=boxes.find(b=>b.id===boxId);
      if(!box)throw Error("Select an inbox first.");
      if(action==="mailbox.search"){
        const q=String(fields.q);
        if(!confirm("Search "+box.email+" for "+q+"?"))return;
        setQuery(q); await search(q); edit(""); return;
      }
      if(!box.permissions.includes("mail.send"))throw Error("Choose a mailbox with sending permission.");
      const draft:Composition={boxId,to:String(fields.to??""),cc:"",bcc:"",body:String(fields.body),
        subject:String(fields.subject??""),agentReview:true};
      if(action==="mailbox.reply"){
        if(!matches.some(m=>m.boxId===boxId && m.id===target))throw Error("Search and choose the original message.");
        const message=await call<Letter>("read",{boxId,id:target});
        if(message.boxId!==boxId || message.id!==target)throw Error("Message changed. Search again.");
        draft.to=replyRecipients(message,boxes,false);
        draft.subject="Re: "+message.subject;
        draft.replyId=target;
      }
      compose(draft); edit(""); show(""); return;
    }
    if (action === "form.save") {
      const box = boxes.find((b) => b.id === boxId);
      if (!box) throw Error("Select a verified mailbox.");
      payload.boxId = boxId;
      detail += "\nTo " + box.email;
    }
    const automation=action==="automation.schedule";
    if (action === "campaign.schedule" || automation) {
      if(automation && !capabilities?.automation)throw Error("Automation requires an active allowance and campaign approval permission.");
      const { campaigns } = await call<{ campaigns: Campaign[] }>("campaign.list", {
        projectId,
      });
      const c = campaigns.find((i) => i.id === fields.campaignId && i.status === "approved");
      if (!c) throw Error("Review and approve the campaign first in Campaigns.");
      detail +=
        "\n" + c.selected.length + " selected · " + c.scheduledAt + " · " + c.timezone + " · " + c.artifact;
      payload.approval = c.approval;
      if(automation){
        detail+="\nAuthorize one scheduled delivery to this approved audience. Cancel it in Campaigns.";
        payload.confirm=true;
        payload.artifact=c.artifact;
      }
    }
    const designAction=action==="design.ai"||action==="design.preview"||action==="design.save";
    if (!confirm((designAction?"Preview ":"Apply ") + action + " for " + projectId + "?\n" + detail)) return;
    if(designAction){
      const draft=await call<Design>(action==="design.ai"?action:"design.preview",payload);
      edit("");
      onDesignReview(draft);
      return;
    }
    const response = await call(action, payload);
    show(JSON.stringify(response, null, 2));
    edit("");
  };
  return (
    <>
      <h2>Review a Zoé proposal</h2>
      <p>
        Keep passwords and private customer content out of prompts. Approval stays in Campaigns. Connect
        accounts directly in Connections.
      </p>
      <fieldset disabled={busy}>
        {!embedded && <><label>
          Describe one action
          <textarea value={prompt} onChange={(e) => ask(e.target.value)} />
        </label>
        <button
          disabled={!prompt.trim()}
          onClick={() =>
            run(async () => {
              show("");
              edit(
                JSON.stringify(
                  await call("assistant.plan", { projectId, prompt, requestId: crypto.randomUUID() }),
                  null,
                  2,
                ),
              );
            })
          }
        >
          Prepare with Zoé
        </button></>}
        {embedded && <p>Use the existing ZoeBuild chat to prepare an email action, then review it here.</p>}
        <label>
          Review or paste a ZoeBuild proposal
          <textarea rows={8} value={proposal} onChange={(e) => edit(e.target.value)} />
        </label>
        <label>
          Mailbox
          <select value={boxId} onChange={(e) => {choose(e.target.value);setMatches([]);selectTarget("");show("");}}>
            <option value="">Choose an inbox</option>
            {boxes
              .filter(b=>b.permissions.some(p=>["mail.manage","mail.read","mail.send"].includes(p)))
              .map(b=><option key={b.id} value={b.id}>{b.email}</option>)}
          </select>
        </label>
        {boxId && <><label>Find a message for a reply
          <input maxLength={128} value={query} onChange={e=>{setQuery(e.target.value);setMatches([]);selectTarget("");}}/>
        </label>
        <button disabled={!query.trim()} onClick={()=>run(()=>search(query))}>Search inbox</button>
        {matches.length>0 && <label>Original message
          <select value={target} onChange={e=>selectTarget(e.target.value)}>
            <option value="">Select a message</option>
            {matches.map(row=><option key={row.id} value={row.id}>{row.sender} · {row.subject} · {row.date}</option>)}
          </select></label>}
        <p>Results stay in Mail. Review the recipient and content in the composer before saving or sending.</p></>}
        <button disabled={!proposal} onClick={() => run(apply)}>
          Review action
        </button>
      </fieldset>
      {result && (
        <>
          <h3>Result</h3>
          <pre>{result}</pre>
        </>
      )}
    </>
  );
}
