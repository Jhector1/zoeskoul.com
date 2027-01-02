"use client";
import { useEffect, useRef, useState } from "react";
import {mailApplication} from "@zoeskoul/app-config/mail-application";
import {
  Archive, Users, Megaphone, Palette, Globe, Sparkles, ShieldCheck,
  ArrowLeft,
  ExternalLink,
  ArrowRight,
  ChevronDown,
  FileText,
  Folder,
  Forward,
  Inbox,
  LogOut,
  Mail,
  MailOpen,
  Menu,
  Paperclip,
  PenLine,
  Plus,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Settings,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { Workspace, sections, type Section, download } from "./Workspace";
import { Body } from "./MessageFrame";
import { Compose, Connect, type Composition } from "./dialogs";
import type {Box, Call, Data, Row, Letter, FileMeta, WireDate, Design} from "./types";
import "./mail.css";
import "grapesjs/dist/css/grapes.min.css";
const errors: Record<string, string> = {
  MAIL_PROVISIONING: "We’re preparing your private workspace. This page checks again automatically.",
  MAIL_SETUP_FAILED: "Workspace setup needs attention. Contact support if retrying does not help.",
  MAIL_SUBSCRIPTION_REQUIRED: "Your subscription needs active mailbox and storage allowances. Check your plan in ZoePayment.",
  MAIL_SERVICE_UNAVAILABLE: "ZoeMail is temporarily unavailable. Please retry in a moment.",
  AUTHENTICATION_FAILED: "Authentication failed. Check your full email address and mailbox password.",
  OAUTH_UNAVAILABLE: "This provider is awaiting authorization. Use another supported account or try again later.",
  HOST_NOT_APPROVED: "These servers are outside the supported provider profiles. Check both names in your provider’s setup guide.",
  HOST_DENIED: "Use a public mail server hostname without a port or URL.",
  PROVIDER_UNAVAILABLE: "The request could not be confirmed. Check connection status before retrying.",
  DISCONNECTED: "This mailbox is disconnected.",
  RATE_LIMIT: "Too many connection attempts. Wait ten minutes.",
  MAIL_POLICY_UNAVAILABLE: "This action needs an active resource allowance.",
  MAIL_DENIED: "You don’t have permission for this action.",
  MAIL_CAPACITY_REACHED: "Your current resource allowance has been reached.",
  SEND_DISABLED: "Delivery is limited to approved test recipients.",
  SCANNER_UNAVAILABLE: "The attachment scanner is unavailable. File transfer is blocked.",
  UNSAFE_ATTACHMENT: "This file cannot be transferred safely.",
  STALE_MESSAGE: "The item changed. Refresh and review the current version.",
  MAIL_DISABLED: "This feature is disabled in the current environment.",
  BUSY: "This mailbox is syncing. Try again shortly.",
  INVALID_REQUEST: "Check your entries and try again.",
  DUPLICATE: "This request or mailbox already exists. Check the connection settings.",
  MAIL_INVALID_EMAIL: "Check the email addresses.",
  TOO_LARGE: "This message or attachment exceeds its size limit.",
  READ_ONLY: "The provider does not allow this change.",
};
const status: Record<string, string> = {
  queued: "Waiting to sync",
  partial: "Partial sync",
  connected: "Connected",
  paused: "Sync paused",
  authentication: "Sign in again",
  retrying: "Retry scheduled",
  disconnected: "Disconnected",
};
const date = (value: WireDate) =>
  new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const logo = (
  <strong className="logo">
    <Mail size={25} />
    ZoeMail
  </strong>
);
const sectionIcons:Record<Section,React.ReactNode>={Campaigns:<Megaphone/>,Website:<FileText/>,"Email Studio":<Palette/>,Subscribers:<Users/>,Domains:<Globe/>,Assistant:<Sparkles/>,Administration:<ShieldCheck/>};
const localDrafts = "$local/drafts";
export type MailWorkspaceProps = { projectId?: string; endpoint?: string; proposal?: string; onProposalConsumed?:()=>void };
export function MailWorkspace(props: MailWorkspaceProps) {
  return <div className={"zoemail-ui"+(props.projectId?" embedded":" standalone")}><MailApp key={props.projectId??"standalone"} {...props}/></div>;
}
function MailApp({projectId,endpoint="/api/mail",proposal,onProposalConsumed}:MailWorkspaceProps) {
  const [section, open] = useState<Section>();
  const [needsWorkspace,setNeedsWorkspace]=useState(false);
  const [offerEnrollment,setOfferEnrollment]=useState(false);
  const [selectedProject,selectProject]=useState("");
  const [reviewDraft,setReviewDraft]=useState<{projectId:string;design:Design}>();
  useEffect(()=>{if(proposal){open("Assistant");showSettings(false);setDrawer(false);}},[proposal]);
  const [data, setData] = useState<Data>(),
    [login, setLogin] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [boxId, setBox] = useState(""),
    [folder, setFolder] = useState("INBOX"),
    [q, setQ] = useState(""),
    [page, setPage] = useState(0);
  const [selected, select] = useState<Letter>(),
    [drawer, setDrawer] = useState(false),
    [settings, showSettings] = useState(false);
  const [connect, setConnect] = useState<boolean|Box>(false),
    [compose, setCompose] = useState<Composition>(),
    [busy, working] = useState(false);
  const stamp = useRef(""),
    serial = useRef(0),
    read = useRef(0),
    generation = useRef(0);
  const boxes = data?.boxes ?? [],
    active = boxes.filter((b) => b.health !== "disconnected");
  const box = active.find((b) => b.id === boxId),
    current = active.find((b) => b.id === selected?.boxId);
  const call: Call = async <T,>(action: string, payload: Record<string, unknown> = {}) => {
    const version = generation.current;
    const business=projectId?null:new URLSearchParams(location.search).get("business");
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ ...payload, ...(business?{business}:{}), ...(projectId?{projectId}:{}), action, stamp: stamp.current }),
    });
    if (version !== generation.current) throw Error("Session changed.");
    if (res.status === 401 || res.status === 403) {
      const denial = res.status === 403 ? await res.json().catch(() => null) : null;
      const unavailable = res.status === 403 && !projectId && denial?.error === "MAIL_WORKSPACE_REQUIRED";
      // An action-level permission denial is not an authentication failure.
      if(res.status===403 && !unavailable && action!=="list")
        throw Error(errors[denial?.error]??"You don’t have permission for this action.");
      if (version !== generation.current) throw Error("Session changed.");
      setNeedsWorkspace(unavailable);
      generation.current++;
      serial.current++;
      read.current++;
      stamp.current = "";
      setLogin(res.status === 401);
      setOfferEnrollment(res.status===403 && !!projectId && action==="list");
      setError("Your business permissions or session have changed.");
      setData(undefined);
      setReviewDraft(undefined);
      selectProject("");
      select(undefined);
      setCompose(undefined);
      setConnect(false);
      throw Error(res.status===401?"Sign in with Zoe Accounts to continue.":"Mail access is not authorized for this project or business.");
    }
    if (res.ok && (action === "download" || action === "inquiry.file" || action === "submission.archive")) {
      const blob=await res.blob();
      if(version!==generation.current)throw Error("Session changed.");
      return blob as T;
    }
    const json = await res.json();
    if (version !== generation.current) throw Error("Session changed.");
    if (!res.ok) {
      if(["MAIL_SUBSCRIPTION_REQUIRED","MAIL_PROVISIONING","MAIL_SETUP_FAILED"].includes(json.error)){
        generation.current++; read.current++;
        setOfferEnrollment(false); setNeedsWorkspace(false); selectProject("");
        setData(undefined); setCompose(undefined); setConnect(false); select(undefined); setReviewDraft(undefined);
        stamp.current="";
      }
      if (action === "send" && (res.status>=500 || !errors[json.error])) throw new TypeError("Check delivery.");
      throw Error(errors[json.error] ?? "ZoeMail is unavailable in this environment. Check your business access and configuration.");
    }
    if (version !== generation.current) throw Error("Session changed.");
    if (stamp.current && stamp.current !== json.stamp) {
      generation.current++; serial.current++; read.current++; stamp.current="";
      setData(undefined); setReviewDraft(undefined); selectProject(""); select(undefined); setCompose(undefined); setConnect(false);
      throw Error("Account changed. Reload the workspace.");
    }
    stamp.current = json.stamp;
    return json.result;
  };
  const refresh = async () => {
    const n = ++serial.current;
    try {
      const next = await call<Data>("list", { boxId, folder, q, page });
      if (n === serial.current) {
        setNeedsWorkspace(false);
        setData(next);
        setError(previous=>previous===errors.MAIL_SETUP_FAILED || previous===errors.MAIL_PROVISIONING || previous===errors.MAIL_SERVICE_UNAVAILABLE || previous===errors.MAIL_SUBSCRIPTION_REQUIRED ? "" : previous);
        if(!projectId && next.projects) selectProject(previous=>next.projects!.some(p=>p.id===previous)?previous:next.projects![0]?.id??"");
        setOfferEnrollment(false);
        setLogin(false);
        select((prev) =>
          prev && next.boxes.some((b) => b.id === prev.boxId && b.health !== "disconnected")
            ? prev
            : undefined,
        );
        setCompose((prev) =>
          prev &&
          next.boxes.some(
            (b) =>
              b.id === prev.boxId && b.permissions.includes("mail.send") && b.health !== "disconnected",
          )
            ? prev
            : undefined,
        );
      }
    } catch (e) {
      if (n === serial.current) setError((e as Error).message);
    }
  };
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15000);
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) location.reload();
    };
    window.addEventListener("pageshow", restore);
    return () => {
      serial.current++;
      clearInterval(timer);
      window.removeEventListener("pageshow", restore);
    };
  }, [boxId, folder, q, page]);
  function go(id = "", path = "INBOX") {
    open(undefined);
    read.current++;
    setBox(id);
    setFolder(path);
    setPage(0);
    setQ("");
    select(undefined);
    setDrawer(false);
    showSettings(false);
    setError("");
  }
  async function run(fn: () => Promise<void>) {
    setError("");
    working(true);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      working(false);
    }
  }
  function edit(kind: "reply" | "all" | "forward" | "new", m?: Letter) {
    const forward = kind === "forward";
    const writable = active.filter((b) => b.permissions.includes("mail.send"));
    const exclude = new Set(active.map((b) => b.email));
    const addresses = (s: string) =>
      s
        .split(",")
        .map((a) => a.trim())
        .filter((a) => a && !exclude.has(a));
    const to =
      m && !forward
        ? [
            ...new Set([
              ...addresses(m.replyTo || m.sender),
              ...(kind === "all" ? addresses(m.recipients) : []),
            ]),
          ].join(", ")
        : "";
    setCompose({
      boxId: m?.boxId || writable.find((b) => b.id === boxId)?.id || writable[0]?.id,
      to,
      cc: m && kind === "all" ? addresses(m.cc).join(", ") : "",
      bcc: "",
      subject: m ? (forward ? "Fwd: " : "Re: ") + m.subject : "",
      replyId: !forward ? m?.id : undefined,
      body: m
        ? "\n\nOn " +
          date(m.date) +
          ", " +
          m.sender +
          " wrote:\n" +
          m.body
            .split("\n")
            .map((s) => "> " + s)
            .join("\n")
        : "",
    });
  }
  function openRow(m: Pick<Row, "boxId" | "id" | "seen">) {
    const n = ++read.current;
    void run(async () => {
      const full = await call<Letter>("read", { boxId: m.boxId, id: m.id });
      if (n !== read.current) return;
      if (full.path === localDrafts) {
        setCompose({
          boxId: m.boxId,
          to: full.recipients,
          cc: full.cc,
          bcc: full.bcc,
          subject: full.subject,
          body: full.body,
          draftId: m.id,
        });
        return;
      }
      select(full);
      if (!m.seen && boxes.find((b) => b.id === m.boxId)?.permissions.includes("mail.manage")) {
        await call("seen", { boxId: m.boxId, id: m.id, value: true });
        if (n === read.current) select({ ...full, seen: true });
      }
    });
  }
  function mutate(action: string, extra: Record<string, unknown>) {
    if (!selected) return;
    const m = selected;
    void run(async () => {
      await call(action, { boxId: m.boxId, id: m.id, ...extra });
      if (action === "move" || action === "seen") select(undefined);
      else select({ ...m, flagged: !m.flagged });
    });
  }
  const toast =
    error || notice ? (
      <div role="status" className={error ? "toast err" : "toast"}>
        {error || notice}
        <button
          onClick={() => {
            setNotice("");
            setError("");
          }}
        >
          <X size={16} />
        </button>
      </div>
    ) : null;
  useEffect(()=>()=>{generation.current++;read.current++;},[]);
  const synchronize = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const form = synchronize.current;
    if (!login || projectId || !form || location.origin !== mailApplication.productionOrigin) return;
    // A lost session cookie must leave a manual retry, never a redirect loop.
    try {
      const key = "zoemail.ssoAttempt";
      const now = Date.now();
      if (Math.abs(now - Number(sessionStorage.getItem(key))) < 60000) return;
      sessionStorage.setItem(key, String(now));
      form.requestSubmit();
    } catch { /* Storage unavailable. Keep the same explicit continuation. */ }
  }, [login, projectId]);
  if (needsWorkspace && !projectId)
    return (
      <main className="sign">
        <section>
          {logo}
          <h1>Request access to ZoeMail</h1>
          <p>You’re signed in. Ask your business administrator to enable Mail access for this account.</p>
          <button className="primary" onClick={() => void refresh()}>Check access again</button>
          <form method="post" action="/api/auth/logout">
            <button>Sign out of Zoe apps</button>
          </form>
        </section>
      </main>
    );
  if (login || !data)
    return (
      <main className="sign">
        <section>
          {logo}
          <h1>{login ? "Welcome to ZoeMail" : error===errors.MAIL_PROVISIONING ? "Setting up ZoeMail" : error===errors.MAIL_SUBSCRIPTION_REQUIRED ? "Check your subscription" : error ? "Mail unavailable" : "Opening your inbox…"}</h1>
          {login && !projectId ? (
            <>
              <p>Use your Zoe Accounts identity to access business email.</p>
              {(typeof window!=="undefined" && (window.location.origin===mailApplication.stagingOrigin || window.location.origin===mailApplication.productionOrigin) ? ["keycloak"] : ["google", "keycloak"]).map((p) => (
                <form key={p} ref={p === "keycloak" ? synchronize : undefined} method="post"
                  action={location.origin === mailApplication.productionOrigin ? "/api/auth/start?silent=1" : "/api/auth/start?provider=" + p}>
                  <button className="primary">
                    Continue with {p === "google" ? "Google" : "Zoe Accounts"}
                  </button>
                </form>
              ))}
            </>
          ) : (
            error && (
              <>
                <p>{projectId && login ? "Your ZoeBuild session or Mail access has expired. Sign in again." : error}</p>
                {projectId && !login && offerEnrollment && <button className="primary" disabled={busy} onClick={()=>void run(async()=>{
                  await call("project.enroll");
                  setOfferEnrollment(false);
                })}><Plus size={16}/> Enable project email</button>}
                <button disabled={busy}
                  onClick={() => {
                    go();
                    void refresh();
                  }}
                >
                  Retry
                </button>
              </>
            )
          )}
        </section>
      </main>
    );
  const folders = box?.folders.filter((f) => f.path !== "INBOX") ?? [];
  const trash = current?.folders.find((f) => f.special === "\\Trash");
  const threads = selected?.related ?? [];
  return (
    <main className={"shell" + (drawer ? " drawer" : "") + (selected ? " reading" : "")}>
      <aside>
        <div className="row">
          {logo}
          <button className="mobile" onClick={() => setDrawer(false)}>
            <X />
          </button>
        </div>
        <button
          className="primary"
          onClick={() => (active.length ? edit("new") : setConnect(true))}
          disabled={
            active.length ? !active.some((b) => b.permissions.includes("mail.send")) : !data.canConnect
          }
        >
          {active.length ? (
            <>
              <PenLine />
              Compose
            </>
          ) : (
            <>
              <Plus />
              Connect mailbox
            </>
          )}
        </button>
        <nav>
          {sections.filter(name=>!projectId||name!=="Administration").map((name) => (
            <button
              key={name}
              className={name === section ? "active" : ""}
              onClick={() => {
                go();
                open(name);
              }}
            >
              {sectionIcons[name]}<span>{projectId&&name==="Assistant"?"AI proposals":name}</span>
            </button>
          ))}
          <button className={!section && !boxId && !settings ? "active" : ""} onClick={() => go()}>
            <Inbox />
            {projectId?"Business inbox":"Unified inbox"}
          </button>
          <h3>Mailboxes</h3>
          {active.map((b) => (
            <button
              key={b.id}
              className={boxId === b.id && !settings ? "active" : ""}
              onClick={() => go(b.id)}
            >
              <span className={"dot " + b.health} />
              <span>{b.email}</span>
            </button>
          ))}
          {data.canConnect && (
            <button onClick={() => setConnect(true)}>
              <Plus />
              Add mailbox
            </button>
          )}
          {box && (
            <>
              <h3>Folders</h3>
              {["INBOX", localDrafts, ...folders.map((f) => f.path)].map((p) => (
                <button
                  key={p}
                  className={folder === p && !settings ? "active" : ""}
                  onClick={() => go(box.id, p)}
                >
                  {p === localDrafts ? <FileText /> : p === "INBOX" ? <Inbox /> : <Folder />}
                  <span>{p === localDrafts ? "Local drafts" : p}</span>
                </button>
              ))}
            </>
          )}
        </nav>
        <button
          onClick={() => {
            select(undefined);
            open(undefined);
            showSettings(true);
            setDrawer(false);
          }}
        >
          <Settings />
          Connections
        </button>
        {projectId && data.mailRoute && /^[0-9a-f]{32}$/.test(data.mailRoute) && (
          <button type="button" onClick={() => window.open(
            mailApplication.productionOrigin + (data.directory ? "/" : "/t/" + data.mailRoute), "_blank", "noopener,noreferrer",
          )}>
            <ExternalLink />
            Open ZoeMail
          </button>
        )}
        {!projectId && <form method="post" action="/api/auth/logout">
          <button>
            <LogOut />
            Sign out of Zoe apps
          </button>
        </form>}
      </aside>
      <section className="workspace">
        <header>
          <button className="mobile" aria-label="Email navigation" onClick={() => setDrawer(true)}>
            <Menu />
          </button>
          <h2>
            {section ??
              (settings
                ? "Connections"
                : box
                  ? folder === localDrafts
                    ? "Local drafts"
                    : folder
                  : (projectId?"Business inbox":"Unified inbox"))}
          </h2>
          {!section && !settings && !!active.length && (
            <>
              <label className="search">
                <Search />
                <input
                  placeholder="Search mail"
                  value={q}
                  onChange={(e) => {
                    setPage(0);
                    setQ(e.target.value);
                    select(undefined);
                  }}
                />
              </label>
              <button
                disabled={busy}
                aria-label="Refresh"
                onClick={() =>
                  run(async () => {
                    for (const b of box ? [box] : active)
                      if (b.permissions.includes("mail.sync")) await call("sync", { boxId: b.id });
                  })
                }
              >
                <RefreshCw />
              </button>
            </>
          )}
        </header>
        {section ? (
          <Workspace key={section} section={section} call={call} boxes={active} compose={setCompose} fixedProjectId={projectId} proposal={proposal} onProposalConsumed={onProposalConsumed}
            projects={data.projects??[]} moreProjects={data.moreProjects} capabilities={data.capabilities} selectedProject={selectedProject} onProjectSelected={(id)=>{selectProject(id);setReviewDraft(undefined);}}
            initialDraft={reviewDraft && reviewDraft.projectId===(projectId??selectedProject)?reviewDraft.design:undefined}
            onDraftConsumed={()=>setReviewDraft(undefined)}
            onDesignReview={(design)=>{setReviewDraft({projectId:projectId??selectedProject,design});open("Email Studio");}}/>
        ) : settings ? (
          <div className="settings">
            <h1>Business mailboxes</h1>
            <p>Credentials stay encrypted. Disconnecting leaves the original provider mailbox intact.</p>
            {boxes.map((b) => (
              <article key={b.id}>
                <strong>{b.email}</strong>
                <p>
                  {status[b.health]} · {b.syncedAt ? date(b.syncedAt) : "No sync yet"}
                </p>
                <p>
                  IMAP {b.imap} · 993
                  <br />
                  SMTP {b.smtp} · {b.port}
                  <br />
                  {b.saveSent ? "Save a copy in Sent" : "Provider manages Sent"}
                </p>
                {b.health === "authentication" && (
                  <p>Update the credentials for this address to resume synchronization.</p>
                )}
                {data.canConnect && b.health !== "disconnected" && b.permissions.includes("mail.manage") &&
                  <button disabled={busy} onClick={()=>setConnect(b)}>Update credentials</button>}
                {b.health !== "disconnected" && b.permissions.includes("mail.manage") && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const text = new FormData(e.currentTarget).get("signature");
                      void run(async () => {
                        await call("signature", { boxId: b.id, text });
                        setNotice("Mailbox signature saved.");
                      });
                    }}
                  >
                    <label>
                      Mailbox signature
                      <textarea name="signature" defaultValue={b.signature} maxLength={1200} rows={2} />
                    </label>
                    <button disabled={busy}>Save signature</button>
                  </form>
                )}
                {b.health !== "disconnected" && (
                  <div className="row">
                    <button
                      disabled={busy || !b.permissions.includes("mail.sync")}
                      onClick={() =>
                        run(async () => {
                          await call("sync", { boxId: b.id });
                        })
                      }
                    >
                      Sync now
                    </button>
                    {b.permissions.includes("mail.manage") && (
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (
                            confirm(
                              "Disconnect " +
                                b.email +
                                " and clear the synchronized cache? Local drafts will be hidden until you reconnect.",
                            )
                          )
                            void run(async () => {
                              await call("disconnect", { boxId: b.id });
                              setBox("");
                              setFolder("INBOX");
                              setQ("");
                              setPage(0);
                            });
                        }}
                      >
                        Disconnect
                      </button>
                    )}
                  </div>
                )}
              </article>
            ))}
            {data.canConnect && (
              <button className="primary" onClick={() => setConnect(true)}>
                <Plus />
                Connect mailbox
              </button>
            )}
            <h2>Recent submissions</h2>
            {data.actions.map((a) => (
              <p key={a.id}>
                {date(a.createdAt)} · {a.status} · {boxes.find((b) => b.id === a.boxId)?.email} ·{" "}
                {a.id.slice(0, 8)}
                {a.archived && <button title="Download submission (not proof of delivery)" disabled={busy} onClick={() => void run(async () => {
                  download(await call<Blob>("submission.archive", { boxId: a.boxId, id: a.id }), "submission.eml");
                })}><Archive size={14} /> Archive</button>}
              </p>
            ))}
          </div>
        ) : !active.length ? (
          <section className="welcome">
            <div className="emblem">
              <MailOpen size={43} />
            </div>
            <h1>Bring your inbox to ZoeMail</h1>
            <p>
              Connect an existing business address to read and send email here. Your provider keeps hosting
              your mailbox.
            </p>
            {data.canConnect ? (
              <button className="primary" onClick={() => setConnect(true)}>
                <Plus />
                Connect your first mailbox
              </button>
            ) : (
              <p>{data.capabilities?.connectionAllowance===false
                ? "Connecting a mailbox requires a provider connection allowance. Check your ZoePayment plan."
                : "Ask the business owner for mailbox access."}</p>
            )}
          </section>
        ) : (
          <div className="panes">
            <section className="list">
              {box?.folders.find((f) => f.path === folder)?.partial && (
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await call("history", { boxId, folder });
                    })
                  }
                >
                  Load older messages
                </button>
              )}
              <div className="summary">
                {box ? status[box.health] : active.length + " mailbox" + (active.length === 1 ? "" : "es")}{" "}
                · {busy ? "Updating…" : data.letters.length + " messages"}
                {active.some((b) => b.health !== "connected") && (
                  <button onClick={() => showSettings(true)}>Status</button>
                )}
              </div>
              {!data.letters.length && (
                <p className="empty">
                  {q
                    ? "No matching messages"
                    : box?.health === "queued"
                      ? "Awaiting first sync"
                      : "No messages in this view"}
                </p>
              )}
              {data.letters.map((m) => (
                <button
                  key={m.id + m.boxId}
                  className={
                    "item " +
                    (selected?.id === m.id && selected?.boxId === m.boxId ? "chosen " : "") +
                    (m.seen ? "" : "unread")
                  }
                  onClick={() => openRow(m)}
                >
                  <span className="row">
                    <strong>
                      {m.path === localDrafts ? m.recipients || "Draft" : m.sender || "Unknown sender"}
                    </strong>
                    <time>{date(m.date)}</time>
                  </span>
                  <span>
                    {m.flagged && <Star size={13} />} {m.subject || "(No subject)"}{" "}
                    {!!(m.attachments as unknown[]).length && <Paperclip size={13} />}
                  </span>
                  <small>{m.preview}</small>
                </button>
              ))}
              {(page > 0 || data.more) && (
                <div className="row">
                  <button disabled={!page} onClick={() => setPage(page - 1)}>
                    <ArrowLeft />
                    Previous
                  </button>
                  <button disabled={!data.more} onClick={() => setPage(page + 1)}>
                    Next
                    <ArrowRight />
                  </button>
                </div>
              )}
            </section>
            <section className="reader">
              {selected && current ? (
                <>
                  <div className="tools">
                    <button
                      aria-label="Back"
                      onClick={() => {
                        read.current++;
                        select(undefined);
                      }}
                    >
                      <ArrowLeft />
                    </button>
                    {current.permissions.includes("mail.manage") && (
                      <>
                        <button
                          aria-label="Toggle star"
                          onClick={() => mutate("flag", { value: !selected.flagged })}
                        >
                          <Star fill={selected.flagged ? "currentColor" : "none"} />
                        </button>
                        <button aria-label="Mark unread" onClick={() => mutate("seen", { value: false })}>
                          <Mail />
                        </button>
                        <label className="move">
                          <Archive />
                          Move <ChevronDown />
                          <select
                            aria-label="Move to folder"
                            value=""
                            onChange={(e) => mutate("move", { target: e.target.value })}
                          >
                            <option disabled value="">
                              Move to…
                            </option>
                            {current.folders
                              .filter((f) => f.path !== selected.path)
                              .map((f) => (
                                <option key={f.path}>{f.path}</option>
                              ))}
                          </select>
                        </label>
                        {trash && trash.path !== selected.path && (
                          <button
                            aria-label="Move to trash"
                            onClick={() => mutate("move", { target: trash.path })}
                          >
                            <Trash2 />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  <article>
                    <h1>{selected.subject || "(No subject)"}</h1>
                    <div className="row">
                      <strong>{selected.sender}</strong>
                      <time>{date(selected.date)}</time>
                    </div>
                    <p>
                      To {selected.recipients}
                      {selected.cc && " · Cc " + selected.cc}
                    </p>
                    <Body key={selected.id + current.id} letter={selected} call={call} />
                    {selected.attachments.map((a) => (
                      <ScannedFile
                        key={selected.id + a.hash + a.index}
                        file={a}
                        load={() =>
                          call<Blob>("download", {
                            boxId: current.id,
                            id: selected.id,
                            index: a.index,
                            hash: a.hash,
                          })
                        }
                      />
                    ))}
                    {current.permissions.includes("mail.send") && (
                      <div className="tools">
                        <button className="primary" onClick={() => edit("reply", selected)}>
                          <Reply />
                          Reply
                        </button>
                        <button onClick={() => edit("all", selected)}>
                          <ReplyAll />
                          Reply all
                        </button>
                        <button onClick={() => edit("forward", selected)}>
                          <Forward />
                          Forward
                        </button>
                      </div>
                    )}
                    {threads.length > 0 && <h3>In this conversation</h3>}
                    {threads.map((m) => (
                      <button key={m.id} onClick={() => openRow(m)}>
                        {m.subject} · {date(m.date)}
                      </button>
                    ))}
                  </article>
                </>
              ) : (
                <div className="welcome">
                  <MailOpen size={34} />
                  <h2>Select a message</h2>
                  <p>Remote images are blocked for privacy.</p>
                </div>
              )}
            </section>
          </div>
        )}
      </section>
      {connect && (
        <Connect rotate={typeof connect==="object"?connect:undefined}
          call={call}
          close={() => setConnect(false)}
          done={(id) => {
            setConnect(false);
            go(id);
            setNotice("Authentication verified. Mailbox queued for sync.");
            void refresh();
          }}
        />
      )}
      {compose && (
        <Compose sendEnabled={data.capabilities?.send!==false}
          boxes={active.filter((b) => b.permissions.includes("mail.send"))}
          initial={compose}
          call={call}
          close={() => setCompose(undefined)}
          done={(text) => {
            setCompose(undefined);
            setNotice(text);
            void refresh();
          }}
        />
      )}
      {toast}
    </main>
  );
}

function ScannedFile({ file, load }: { file: FileMeta; load: () => Promise<Blob> }) {
  const [status, show] = useState("Scan before download");
  return (
    <button
      disabled={status === "Scanning…"}
      onClick={async () => {
        show("Scanning…");
        try {
          const data = await load();
          download(data, file.name);
          show("Clean at download");
        } catch (e) {
          show(e instanceof Error ? e.message : "Scanner unavailable. Download blocked.");
        }
      }}
    >
      <Paperclip />
      {file.name} · {file.size} B · {status}
    </button>
  );
}
