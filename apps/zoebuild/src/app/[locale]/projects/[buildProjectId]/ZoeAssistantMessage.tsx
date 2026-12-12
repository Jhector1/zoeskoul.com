"use client";

import { useEffect, useState } from "react";
import MathMarkdown from "@zoeskoul/learner-workspace/ui/markdown/MathMarkdown";
import { nextZoeResponseTypingLength } from "@/lib/build/zoeResponseTyping";
import styles from "./ZoeAssistantMessage.module.css";
import ZoeChatMessageActions from "./ZoeChatMessageActions";
import { zoeAiBillingAction } from "@/lib/build/zoeAiBillingAction";
import type { ZoeChatTurn } from "@/lib/build/zoeChatTurns";

/** The shared package owns Markdown, math, links, tables and code blocks.
 * Reveals only a completed model response; it does not simulate streamed tokens.
 * Screen readers receive the full text during the visual typing effect.
 */
export default function ZoeAssistantMessage({ message, role, animate, locale, savedVersion, onReusePrompt, onOpenHistory }: Readonly<{
  message: string;
  role: ZoeChatTurn["role"];
  animate: boolean;
  locale: string;
  savedVersion?: number;
  onReusePrompt?: () => void;
  onOpenHistory?: () => void;
}>) {
  const billingAction = zoeAiBillingAction(role, message, locale);
  const reveal = animate && role === "assistant" && !billingAction;
  const [length, setLength] = useState(() => reveal ? 0 : message.length);

  useEffect(() => {
    if (!reveal || typeof window === "undefined" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ||
      document.visibilityState === "hidden") {
      setLength(message.length);
      return;
    }

    const interval = window.setInterval(() => {
      setLength(previous => {
        const next = nextZoeResponseTypingLength(previous, message.length);
        if (next >= message.length) window.clearInterval(interval);
        return next;
      });
    }, 35);
    return () => window.clearInterval(interval);
  }, [message, reveal]);

  if (role === "user") {
    return (
      <div className={styles.turn}>
        <article className={`zb-project-assistant-message ${styles.bubble} ${styles.userBubble}`}
          data-chat-role="user">
          <span className={styles.userText}>{message}</span>
        </article>
        <ZoeChatMessageActions message={message} role={role} savedVersion={savedVersion} onReusePrompt={onReusePrompt} onOpenHistory={onOpenHistory}/>
      </div>
    );
  }

  const typing = reveal && length < message.length;
  return (
    <div className={styles.turn}>
      <article className={`zb-project-assistant-message ${styles.bubble} ${styles.assistantBubble}`}
        data-chat-role="assistant" aria-label={typing ? message : undefined}>
        <div className={`${styles.content} ${typing ? styles.typing : ""}`}
          aria-hidden={typing ? true : undefined}>
          <MathMarkdown content={typing ? message.slice(0, length) : message} className={styles.markdown} />
          {typing ? <span className={styles.cursor} aria-hidden="true" /> : null}
        </div>
      </article>
      {!typing && billingAction ? <div className="flex flex-wrap items-center gap-2 px-1 text-xs">
        <a href={billingAction.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center rounded-md border border-current/20 px-2.5 py-1.5 font-medium hover:bg-current/5 focus-visible:outline focus-visible:outline-2">{billingAction.label} ↗</a>
        <span className="opacity-70">{billingAction.detail}</span>
      </div> : null}
      {!typing ? <ZoeChatMessageActions message={message} role={role} savedVersion={savedVersion} onReusePrompt={onReusePrompt} onOpenHistory={onOpenHistory}/> : null}
    </div>
  );
}
