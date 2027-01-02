"use client";
import { useRef, useEffect, useState, type ReactNode } from "react";
import {mailApplication} from "@zoeskoul/app-config/mail-application";
import { X, Send, LockKeyhole } from "lucide-react";
import type { Call, Box } from "./types";

type Props = { call: Call; close: () => void; done: (result: string) => void };
function Modal({
  title,
  busy,
  close,
  children,
}: {
  title: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="row">
        <h2>{title}</h2>
        <button aria-label="Close" disabled={busy} onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  );
}
type Servers = { imap: string; smtp: string; port: number };
const empty = { imap: "", smtp: "", port: 587 };
async function authorize(call:Call,provider:string,email:string){
  const popup=window.open("about:blank","_blank","width=520,height=720");
  if(!popup)throw Error("Allow pop-ups to authorize your mailbox.");
  try{
    const {url,state}=await call<{url:string;state:string}>("oauth.begin",{provider,email});
    const ticket=await new Promise<string>((resolve,reject)=>{
      const cleanup=()=>{window.removeEventListener("message",receive);clearTimeout(timer);};
      const receive=(event:MessageEvent)=>{
        if(event.origin!==mailApplication.productionOrigin || event.source!==popup || event.data?.state!==state ||
           !/^[0-9a-f]{64}$/.test(event.data?.ticket))return;
        cleanup();resolve(event.data.ticket);
      };
      const timer=setTimeout(()=>{cleanup();reject(Error("Authorization expired. Please try again."));},300000);
      window.addEventListener("message",receive);
      popup.location.replace(url);
    });
    return {ticket,state};
  }finally{popup.close();}
}
export function Connect({ call, close, done, rotate }: Props & {rotate?:Box}) {
  const [provider, choose] = useState(rotate?.provider??"network-solutions"),
    [servers, set] = useState<Servers>(rotate?{imap:rotate.imap,smtp:rotate.smtp,port:rotate.port}:empty),
    [busy, check] = useState(false);
  const [error, warn] = useState(""),
    [tip, hint] = useState(""),
    [open, expand] = useState(false);
  const oauth=provider==="google" || provider==="microsoft";
  const rev = useRef(0);
  async function suggest(email: string) {
    const domain = email.split("@")[1]?.toLowerCase();
    if (!domain) return;
    const id = ++rev.current;
    try {
      const profile = await call<Servers | null>("profile", { domain,provider });
      if (id !== rev.current) return;
      if (profile) set(profile);
      expand(!profile);
      hint(
        profile
          ? "Review the suggested settings below."
          : "Enter the supported servers shown by your provider.",
      );
    } catch (e) {
      if (id === rev.current) warn((e as Error).message);
    }
  }
  return (
    <Modal title="Connect a mailbox" busy={busy} close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          warn("");
          check(true);
          try {
            const result = await call<{ id: string }>("connect", {
              provider,rotate:rotate?.id,
              ...(oauth?await authorize(call,provider,String(form.get("email"))):{...servers,password:form.get("password")}),
              email: form.get("email"),

              saveSent: rotate?.saveSent??form.has("saveSent"),
            });
            done(result.id);
          } catch (e) {
            warn((e as Error).message);
            expand(true);
          } finally {
            check(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Provider
            <select aria-label="Provider" disabled={!!rotate} value={provider} onChange={(e) => {rev.current++;choose(e.target.value);set(empty);warn("");hint("");}}>
              <option value="network-solutions">Network Solutions · Professional Email</option>
              <option value="google">Gmail and Google Workspace</option>
              <option value="microsoft">Outlook and Microsoft 365</option>
              <option value="generic">Other IMAP and SMTP provider</option>
            </select>
          </label>
          {provider === "network-solutions" && (
            <p>
              Use the servers listed for your domain in the{" "}
              <a
                target="_blank"
                rel="noreferrer"
                href="https://www.networksolutions.com/help/article/update-email-client-settings"
              >
                provider’s setup guide
              </a>
              .
            </p>
          )}
          <label>
            Business email
            <input
              required
              type="email"
              name="email"
              autoComplete="username" readOnly={!!rotate} defaultValue={rotate?.email}
              placeholder="name@company.com"
              onChange={() => {
                rev.current++;
                set(empty);
                hint("");
              }}
              onBlur={(e) => {if(!oauth && !rotate)void suggest(e.target.value);}}
            />
          </label>
          {oauth?<p>Authorize access in the provider window. You can disconnect at any time.</p>:<>
          <label>
            Mailbox password
            <input required name="password" type="password" autoComplete="off" maxLength={1024} />
          </label>
          {tip && <p>{tip}</p>}
          {!rotate && <details open={open} onToggle={(e) => expand(e.currentTarget.open)}>
            <summary>Advanced server settings</summary>
            <label>
              Incoming IMAP · TLS 993
              <input
                value={servers.imap}
                onChange={(e) => {
                  rev.current++;
                  set({ ...servers, imap: e.target.value });
                }}
              />
            </label>
            <label>
              Outgoing SMTP
              <input
                value={servers.smtp}
                onChange={(e) => {
                  rev.current++;
                  set({ ...servers, smtp: e.target.value });
                }}
              />
            </label>
            <label>
              SMTP security
              <select
                value={servers.port}
                onChange={(e) => {
                  rev.current++;
                  set({ ...servers, port: Number(e.target.value) });
                }}
              >
                <option value="587">STARTTLS · 587</option>
                <option value="465">TLS · 465</option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" name="saveSent" />
              Save a copy in Sent if the provider does not
            </label>
          </details>}</>}
          {error && (
            <p className="err" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={!oauth && (!servers.imap || !servers.smtp)}>
            <LockKeyhole />
            {busy ? "Checking IMAP and SMTP…" : "Verify and connect"}
          </button>
        </fieldset>
      </form>
    </Modal>
  );
}

export type Composition = {
  boxId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  draftId?: string;
  replyId?: string;
  agentReview?: boolean;
};
export function Compose({
  call,
  close,
  done,
  boxes,
  sendEnabled,
  initial,
}: Props & { boxes: Box[]; initial: Composition; sendEnabled:boolean }) {
  const [fields, set] = useState(initial),
    [busy, working] = useState(false),
    [error, warn] = useState("");
  const [file, attach] = useState<File>(),
    [locked, lock] = useState(false);
  const key = useRef(crypto.randomUUID());
  const dismiss = () => {
    if (locked || (fields === initial && !file) || confirm("Close and discard unsaved changes?")) close();
  };
  async function submit(action: "draft" | "discard" | "send") {
    if (busy || locked || (action==="send" && !sendEnabled)) return;
    const {agentReview,...message}=fields;
    if(action==="send" && agentReview && !confirm("Send this reviewed message now?\nFrom "+boxes.find(b=>b.id===fields.boxId)?.email+
      "\nTo "+fields.to+"\nCc "+fields.cc+"\nBcc "+fields.bcc+"\nSubject "+fields.subject+
      (file?"\nAttachment "+file.name:"")+"\n\n"+fields.body))return;
    working(true);
    warn("");
    try {
      if (action !== "send") {
        if (file && action === "draft")
          throw Error("Local drafts support text only. Remove the file to save.");
        await call(action, message);
        return done(action === "draft" ? "Saved to local drafts." : "Draft discarded.");
      }
      let upload;
      if (file) {
        if (file.size > 4194304) throw Error("Choose a smaller attachment.");
        const reader = new FileReader();
        const data = await new Promise<string>((resolve, reject) => {
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = () => reject(Error("File could not be read."));
          reader.readAsDataURL(file);
        });
        upload = { name: file.name, data };
      }
      const { status } = await call<{ status: string }>("send", {
        ...message,
        requestId: key.current,
        file: upload,
      });
      if (status === "accepted") return done("Accepted by the outgoing mail server.");
      if (status === "accepted-copy-pending")
        return done("Accepted by SMTP. Check the Sent folder before taking further action.");
      if (status === "authentication") {
        key.current = crypto.randomUUID();
        throw Error("SMTP authentication failed. Check Connections.");
      }
      lock(true);
      warn("Delivery status is " + status + ". Check Connections and the provider before sending again.");
    } catch (e) {
      if (action === "send" && (e instanceof TypeError || e instanceof SyntaxError)) {
        lock(true);
        warn("Submission status unknown. Check Connections before sending again.");
      } else warn((e as Error).message);
    } finally {
      working(false);
    }
  }
  return (
    <Modal
      title={fields.draftId ? "Edit local draft" : fields.replyId ? "Reply" : "New message"}
      busy={busy}
      close={dismiss}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit("send");
        }}
      >
        <fieldset disabled={busy || locked}>
          <label>
            From
            <select
              value={fields.boxId}
              disabled={!!(fields.draftId || fields.replyId)}
              onChange={(e) => set({ ...fields, boxId: e.target.value })}
            >
              {boxes.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.email}
                </option>
              ))}
            </select>
          </label>
          {(["to", "cc", "bcc", "subject"] as const).map((k) => (
            <label key={k}>
              {{ to: "To", cc: "Cc", bcc: "Bcc", subject: "Subject" }[k]}
              <input
                type={k === "subject" ? "text" : "email"}
                multiple={k !== "subject"}
                required={k === "to" || k === "subject"}
                value={fields[k]}
                maxLength={k === "subject" ? 512 : 1500}
                onChange={(e) => set({ ...fields, [k]: e.target.value })}
              />
            </label>
          ))}
          <textarea
            required
            aria-label="Message"
            rows={8}
            maxLength={128000}
            placeholder="Write your message…"
            value={fields.body}
            onChange={(e) => set({ ...fields, body: e.target.value })}
          />
          {boxes.find((b) => b.id === fields.boxId)?.signature && (
            <button
              type="button"
              onClick={() => {
                const signature = boxes.find((b) => b.id === fields.boxId)?.signature;
                set({ ...fields, body: fields.body + "\n\n-- \n" + signature });
              }}
            >
              Insert signature
            </button>
          )}
          <input
            aria-label="Attach a file"
            type="file"
            accept=".txt,.png,.jpg,.jpeg,.pdf"
            onChange={(e) => attach(e.target.files?.[0])}
          />
          <div className="tools">
            {!sendEnabled && <p>Sending needs an active sending allowance and delivery approval. You can still save a draft.</p>}
            <button className="primary" disabled={!sendEnabled || !boxes.some((b) => b.id === fields.boxId)}>
              <Send />
              {busy ? "Working…" : "Send"}
            </button>
            <button type="button" onClick={() => submit("draft")}>
              Save draft
            </button>
            {fields.draftId && (
              <button
                type="button"
                disabled={fields !== initial || !!file}
                onClick={async () => {
                  working(true);
                  try {
                    await call("mirror", { boxId: fields.boxId, id: fields.draftId });
                    done("Provider draft verified.");
                  } catch {
                    warn("Keep the local draft. Check Drafts for an earlier copy or unsupported filing.");
                  } finally {
                    working(false);
                  }
                }}
              >
                Copy saved draft to provider
              </button>
            )}
            {fields.draftId && (
              <button type="button" onClick={() => submit("discard")}>
                Discard
              </button>
            )}
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="err">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
