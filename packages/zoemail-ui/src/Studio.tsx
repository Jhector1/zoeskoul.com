"use client";
import { useEffect, useRef, useState } from "react";
import type { Editor } from "grapesjs";
import type { Saved, Design } from "./types";
import { MessageFrame } from "./MessageFrame";
import { download, type Tools } from "./Workspace";
import {mailDesignStarter} from "@zoeskoul/platform-server/mail/sdk";
type Fields = Pick<Saved, "subject" | "source" | "preheader">;
export function Studio({ projectId, call, busy, run, capabilities, embedded, initialDraft, onDraftConsumed }: Tools & {embedded?:boolean;initialDraft?:Design;onDraftConsumed?:()=>void}) {
  const [doc, set] = useState<Fields>(()=>initialDraft?{subject:initialDraft.subject,preheader:initialDraft.preheader,source:initialDraft.source}:{...mailDesignStarter});
  useEffect(()=>{if(initialDraft)onDraftConsumed?.();},[]);
  const [saved, commit] = useState<Saved>(),
    [preview, show] = useState<Design|undefined>(initialDraft),
    [mobile, toggle] = useState(false);
  const [list, history] = useState<Pick<Saved, "id" | "subject" | "revision">[]>([]),
    [assets, media] = useState<{ name: string; url: string; id: string }[]>([]);
  const [review, setReview] = useState<{ projectId: string; image: string; preview: string; name: string; approval: string }>();
  const [mediaNotice,setMediaNotice]=useState("");
  useEffect(()=>{
    let live=true;
    // React can tear down the first mount immediately. Avoid issuing a
    // duplicate catalog request that would take the second Studio slot.
    queueMicrotask(()=>{
      if(!live)return;
      void call<{name:string;url:string;id:string}[]>("design.media",{projectId}).then(items=>{
        if(live){media(items);setMediaNotice(items.length?"Published project images ready.":"No approved published project images yet.");}
      }).catch(()=>{if(live)setMediaNotice("Project media unavailable. Retry using Project media.");});
    });
    return ()=>{live=false;};
  },[projectId]);
  const [prompt, ask] = useState(""),
    [recipient, to] = useState(""),
    [visual, enable] = useState(false),
    [dirty, mark] = useState(!!initialDraft),
    [requiresReview, requireReview]=useState(!!initialDraft);
  const container = useRef<HTMLDivElement>(null),
    editor = useRef<Editor | null>(null),
    writing = useRef(false);
  function update(change: Partial<Fields>) {
    set((v) => ({ ...v, ...change }));
    show(undefined);
    mark(true);
  }
  function body() {
    return { projectId, subject: doc.subject, preheader: doc.preheader, source: doc.source };
  }
  async function save(copy = false) {
    if (writing.current) return;
    writing.current = true;
    try {
      const result = await call<Saved>("design.save", {
        ...body(),
        series: copy ? undefined : saved?.series,
        parent: copy ? undefined : saved?.id,
      });
      commit(result);
      requireReview(false);
      set((current) => {
        if (current === doc) {
          mark(false);
          show(result);
        }
        return current;
      });
    } finally {
      writing.current = false;
    }
  }
  useEffect(() => {
    if (!dirty || !saved || requiresReview || busy || writing.current) return;
    const timer = setTimeout(() => void run(() => save(), "Revision saved."), 4000);
    return () => clearTimeout(timer);
  }, [doc, dirty, saved, requiresReview, busy && !writing.current]);
  useEffect(() => {
    if (!visual) return;
    let active = true;
    void run(async () => {
      const [g, m] = await Promise.all([import("grapesjs"), import("grapesjs-mjml")]);
      if (!active || !container.current) return;
      const e = g.default.init({
        container: container.current,
        storageManager: false,
        height: "640px",
        fromElement: false,
        plugins: [
          (editor) =>
            m.default(editor, {
              blocks: [
                "mj-section",
                "mj-column",
                "mj-text",
                "mj-button",
                "mj-image",
                "mj-divider",
                "mj-spacer",
              ],
            }),
        ],
        assetManager: {
          upload: false,
          assets: assets.map((a) => ({ src: a.url, name: a.name, type: "image" })),
        },
      });
      editor.current = e;
      e.setComponents(doc.source);
      e.on("update", () => {
        if (!active) return;
        const source = String(e.runCommand("mjml-code")).trim();
        if (source.startsWith("<mjml>")) update({ source });
      });
    });
    return () => {
      active = false;
      editor.current?.destroy();
      editor.current = null;
    };
  }, [visual]);
  const [previewError,setPreviewError]=useState("");
  useEffect(()=>{
    let active=true;
    const timer=setTimeout(()=>{
      void call<Design>("design.preview",body()).then(result=>{if(active){show(result);setPreviewError("");}})
        .catch(()=>{if(active)setPreviewError("Preview could not be rendered. Review your design or retry Preview.");});
    },650);
    return()=>{active=false;clearTimeout(timer);};
  },[projectId,doc.subject,doc.preheader,doc.source]);
  const latest =
    preview &&
    preview.source === doc.source &&
    preview.subject === doc.subject &&
    preview.preheader === doc.preheader
      ? preview
      : undefined;
  return (
    <>
      <div className="studio-title"><h2>Design your email</h2><p>Build, preview and save a responsive email before sending.</p></div>
      <p>
        {saved ? "Revision " + saved.revision : "New design"} · {requiresReview ? "Review draft · save explicitly" : dirty ? "Unsaved changes" : "Ready"}
      </p>
      <fieldset disabled={busy}>
        <label>
          Subject
          <input value={doc.subject} onChange={(e) => update({ subject: e.target.value })} />
        </label>
        <label>
          Preheader
          <input value={doc.preheader} onChange={(e) => update({ preheader: e.target.value })} />
        </label>
        {!embedded && (!capabilities || capabilities.ai) && <label>
          Ask Zoé to draft or revise
          <textarea
            value={prompt}
            onChange={(e) => ask(e.target.value)}
            placeholder="Use my brand and add a summer offer with a call to action."
          />
        </label>}
        {embedded && <p>Ask Zoé in your project chat to prepare an MJML draft; review it under AI proposals.</p>}
        <div className="tools">
          {!embedded && (!capabilities || capabilities.ai) && <button
            disabled={!prompt.trim()}
            onClick={() =>
              run(async () => {
                const result = await call<Design>("design.ai", {
                  ...body(),
                  prompt,
                  requestId: crypto.randomUUID(),
                });
                enable(false);
                requireReview(true);
                update({ subject: result.subject, preheader: result.preheader, source: result.source });
                show(result);
              }, "Review the generated draft.")
            }
          >
            Generate with Zoé
          </button>}
          <button
            onClick={() =>
              run(async () => {
                const items=await call<{name:string;url:string;id:string}[]>("design.media", { projectId });
                media(items);setMediaNotice(items.length?"Published project images ready.":"No approved published project images yet.");
              }, "Only approved published media can be used.")
            }
          >
            Project media
          </button>
          <button onClick={() => run(async () => history(await call("design.list", { projectId })))}>
            Version history
          </button>
        </div>
        {list.length > 0 && (
          <select
            value=""
            aria-label="Open a revision"
            onChange={(e) => {
              const designId = e.target.value;
              void run(async () => {
                const result = await call<Saved>("design.get", { projectId, designId });
                enable(false);
                set(result);
                commit(result);
                requireReview(false);
                mark(false);
                show(result);
              });
            }}
          >
            <option value="">Open a revision…</option>
            {list.map((i) => (
              <option key={i.id} value={i.id}>
                {i.subject} · {i.revision}
              </option>
            ))}
          </select>
        )}
        {mediaNotice && <p role="status">{mediaNotice}</p>}
        {(!capabilities || capabilities.publication) && <details>
          <summary>Publish a Builder image</summary>
          <label>Choose the original PNG or JPEG from this project (up to 2 MB)
            <input type="file" accept="image/png,image/jpeg" onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              setReview(undefined);
              if (!file) return;
              if (file.size > 2_000_000) return setMediaNotice("Choose an image under 2 MB.");
              void run(async () => {
                const image = await new Promise<string>((resolve,reject) => {
                  const reader = new FileReader();
                  reader.onerror = () => reject(new Error("Unable to read image"));
                  reader.onload = () => resolve(String(reader.result).split(",")[1]);
                  reader.readAsDataURL(file);
                });
                const result = await call<{name:string; approval:string; preview:string}>("design.reviewImage",{projectId,image});
                setReview({ ...result, projectId, image });
              });
            }} />
          </label>
          {review && review.projectId === projectId && <>
            <img alt={review.name} style={{maxWidth:"100%",maxHeight:220}} src={"data:image/png;base64," + review.preview} />
            <p>Anyone with the link can view this copy permanently, even if you delete the original.</p>
            <button type="button" onClick={() => run(async () => {
              const item = await call<{id:string;name:string;url:string}>("design.publishImage",
                { projectId, image:review.image, approval:review.approval, publicConsent:true });
              media(previous => [item, ...previous.filter(a => a.id !== item.id)]);
              setMediaNotice("Published. Insert the image below.");
              setReview(undefined);
            })}>Publish this copy publicly</button>
          </>}
        </details>}
        {assets.map((a) => (
          <button
            key={a.id}
            onClick={() => {
              enable(false);
              update({
                source: doc.source.replace("<mj-column>", '<mj-column><mj-image src="' + a.url + '" />'),
              });
            }}
          >
            Insert {a.name}
          </button>
        ))}
        <div className="tools">
          <button
            onClick={() =>
              visual
                ? enable(false)
                : run(async () => {
                    await call("design.preview", body());
                    enable(true);
                  })
            }
          >
            {visual ? "Edit MJML" : "Visual editor"}
          </button>
          {visual && (
            <>
              <button onClick={() => editor.current?.UndoManager.undo()}>Undo</button>
              <button onClick={() => editor.current?.UndoManager.redo()}>Redo</button>
            </>
          )}
          <button className="primary" onClick={() => run(() => save(), "Saved.")}>
            Save revision
          </button>
          <button onClick={() => run(() => save(true), "New design created.")}>Duplicate</button>
        </div>
        {!visual && (
          <details className="studio-source"><summary>Advanced · MJML source</summary><label>
            MJML source
            <textarea
              aria-label="MJML source"
              value={doc.source}
              rows={9}
              onChange={(e) => update({ source: e.target.value })}
            />
          </label></details>
        )}
      </fieldset>
      {visual && (
        <div style={{ overflow: "auto" }}>
          <div ref={container} style={{ minWidth: 780 }} />
        </div>
      )}
      <div className="tools">
        {["Desktop", "Mobile"].map((mode) => (
          <button
            key={mode}
            disabled={busy}
            onClick={() =>
              run(async () => {
                show(await call("design.preview", body()));
                toggle(mode === "Mobile");
              })
            }
          >
            {mode} preview
          </button>
        ))}
      </div>
      {previewError && <p role="status">{previewError}</p>}
      {latest && (
        <>
          <MessageFrame published html={latest.html} width={mobile ? "390px" : "100%"} />
          <p>Browser simulation. Mail clients may differ.</p>
          <details>
            <summary>Plain text</summary>
            <pre>{latest.text}</pre>
          </details>
          <button onClick={() => download(new Blob([latest.html], { type: "text/html" }), "email.html")}>
            Export HTML
          </button>
          {(!capabilities || capabilities.testSend) && saved && saved.hash === latest.hash && !dirty && (
            <div className="tools">
              <input
                type="email"
                placeholder="Approved test address"
                value={recipient}
                onChange={(e) => to(e.target.value)}
              />
              <button
                disabled={busy || !recipient}
                onClick={() =>
                  run(
                    () =>
                      call("design.test", {
                        projectId,
                        recipient,
                        designId: saved.id,
                        hash: saved.hash,
                        requestId: crypto.randomUUID(),
                      }),
                    "Test queued. Check delivery status.",
                  )
                }
              >
                Queue test
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
