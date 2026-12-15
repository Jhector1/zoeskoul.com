"use client";

import {useEffect, useRef, useState} from "react";
import Tooltip from "@zoeskoul/learner-workspace/ui/Tooltip";
import type {ZoeChatTurn} from "@/lib/build/zoeChatTurns";
import styles from "./ZoeAssistantMessage.module.css";

type Action = "copy" | "edit" | "retry" | "more" | "revert";
function ActionIcon({name}: {name: Action}) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === "copy" ? <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></> : null}
    {name === "edit" ? <><path d="m4 20 4.5-1 11-11a2.1 2.1 0 0 0-3-3l-11 11L4 20Z"/><path d="m14.5 7 3 3"/></> : null}
    {name === "retry" ? <><path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 5v6h-6"/></> : null}
    {name === "more" ? <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></> : null}
    {name === "revert" ? <><path d="M4 10h10a6 6 0 0 1 0 12" transform="translate(0 -3)"/><path d="m8 3-4 4 4 4"/></> : null}
  </svg>;
}

export default function ZoeChatMessageActions({message, role, savedVersion, onReusePrompt, onOpenHistory}: {
  message: string;
  role: ZoeChatTurn["role"];
  savedVersion?: number;
  onReusePrompt?: () => void;
  onOpenHistory?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const reuseLabel = role === "user" ? "Edit as new prompt" : "Ask again as draft";
  const visibleSavedVersion=Number.isSafeInteger(savedVersion)&&savedVersion!==undefined&&savedVersion>0?savedVersion:undefined;
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  async function copy() {
    if (open) triggerRef.current?.focus();
    setOpen(false);
    try {
      await navigator.clipboard.writeText(message);
      setStatus("Copied");
    } catch {
      setStatus("Could not copy. Select the message text to copy it.");
    }
  }

  function reuse() { setOpen(false); onReusePrompt?.(); }
  return <div ref={rootRef} className={`${styles.turnActions} ${role === "user" ? styles.userActions : ""}`}
    onKeyDown={event => {
      if (event.key === "Escape" && open) {event.preventDefault(); setOpen(false); triggerRef.current?.focus();}
    }}>
    <div className={styles.actionRow} role="group" aria-label={role === "user" ? "Prompt actions" : "Response actions"}>
      <Tooltip tip="Copy message" side="top">
        <button type="button" className={styles.iconButton} aria-label="Copy message" onClick={() => void copy()}><ActionIcon name="copy"/></button>
      </Tooltip>
      {onReusePrompt ? <Tooltip tip={reuseLabel} side="top">
        <button type="button" className={styles.iconButton} aria-label={reuseLabel} onClick={reuse}><ActionIcon name={role === "user" ? "edit" : "retry"}/></button>
      </Tooltip> : null}
      <Tooltip tip="More actions" side="top">
        <button ref={triggerRef} type="button" className={styles.iconButton} aria-label="More message actions"
          aria-expanded={open} onClick={() => setOpen(value => !value)}><ActionIcon name="more"/></button>
      </Tooltip>
      {visibleSavedVersion !== undefined ? <span className={styles.actionStatus} aria-label={`Conversation revision ${visibleSavedVersion}`}>R{visibleSavedVersion}</span> : null}
      {status ? <span className={styles.actionStatus} role="status">{status}</span> : null}
    </div>
    {open ? <div className={styles.actionPanel} aria-label="More message actions">
      <button type="button" onClick={() => void copy()}><ActionIcon name="copy"/> Copy message</button>
      {onReusePrompt ? <button type="button" onClick={reuse}><ActionIcon name={role === "user" ? "edit" : "retry"}/> {reuseLabel}</button> : null}
      {onOpenHistory ? <button type="button" onClick={() => {setOpen(false); onOpenHistory();}}><ActionIcon name="revert"/> {visibleSavedVersion === undefined ? "Choose version to revert…" : `Find saved version V${visibleSavedVersion}…`}</button> : null}
    </div> : null}
  </div>;
}
