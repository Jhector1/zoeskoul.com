"use client";

import { useEffect, useState } from "react";
import MathMarkdown from "@zoeskoul/learner-workspace/ui/markdown/MathMarkdown";
import { DATABASE_QUERY_REPLY_PREFIX } from "@/lib/build/zoeDatabaseRecordQuery";
import { presentZoeSearchMarkdown } from "@/lib/build/zoeSearchMarkdownPresentation";
import { nextZoeResponseTypingLength } from "@/lib/build/zoeResponseTyping";
import {readZoeSearchSourceCards} from "@/lib/build/zoeSearchSourceCards";
import ZoeSearchSourceCards from "./ZoeSearchSourceCards";
import styles from "./ZoeAssistantMessage.module.css";
import ZoeChatMessageActions from "./ZoeChatMessageActions";
import { zoeAiBillingAction } from "@/lib/build/zoeAiBillingAction";
import ZoeBillingActionLinks from "@/components/builder/ZoeBillingActionLinks";
import type { ZoeChatTurn } from "@/lib/build/zoeChatTurns";

/** The shared package owns Markdown, math, links, tables and code blocks.
 * Reveals only a completed model response; it does not simulate streamed tokens.
 * Screen readers receive the full text during the visual typing effect.
 */
export default function ZoeAssistantMessage({ message: storedMessage, role, animate, locale, savedVersion, projectId, turnId, onReusePrompt, onOpenHistory }: Readonly<{
  message: string;
  role: ZoeChatTurn["role"];
  animate: boolean;
  locale: string;
  savedVersion?: number;
  projectId?: string;
  turnId?: string;
  onReusePrompt?: () => void;
  onOpenHistory?: () => void;
}>) {
  const presented = role === "assistant" ? presentZoeSearchMarkdown(storedMessage) : storedMessage;
  const sourceCards = role === "assistant" ? readZoeSearchSourceCards(presented) : null;
  const message = sourceCards?.body ?? presented;
  const billingAction = zoeAiBillingAction(role, message, locale);
  const reveal = animate && role === "assistant" && !billingAction && !message.startsWith(DATABASE_QUERY_REPLY_PREFIX);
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
        <ZoeChatMessageActions message={storedMessage} role={role} savedVersion={savedVersion} onReusePrompt={onReusePrompt} onOpenHistory={onOpenHistory}/>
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
          {!typing && sourceCards ? <ZoeSearchSourceCards sources={sourceCards.sources} projectId={projectId} turnId={turnId}/> : null}
          {typing ? <span className={styles.cursor} aria-hidden="true" /> : null}
        </div>
      </article>
      {!typing && billingAction ? <div className="px-1"><ZoeBillingActionLinks action={billingAction}/></div> : null}
      {!typing ? <ZoeChatMessageActions message={storedMessage} role={role} savedVersion={savedVersion} onReusePrompt={onReusePrompt} onOpenHistory={onOpenHistory}/> : null}
    </div>
  );
}
