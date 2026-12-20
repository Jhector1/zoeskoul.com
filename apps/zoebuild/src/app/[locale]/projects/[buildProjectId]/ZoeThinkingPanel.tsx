"use client";

import messageStyles from "./ZoeAssistantMessage.module.css";
import styles from "./ZoeThinkingPanel.module.css";
import activityStyles from "./ZoeActivityText.module.css";
import ZoeActivityIcon from "./ZoeActivityGlyph";
import MathMarkdown from "@zoeskoul/learner-workspace/ui/markdown/MathMarkdown";
import { deriveZoeThinkingActivity, type ZoeThinkingPhase } from "./zoeThinkingActivity";
export type { ZoeThinkingPhase } from "./zoeThinkingActivity";


/**
 * A restrained activity view, never a fabricated reasoning transcript.
 * Phase labels correspond to actual app events; text is limited to the
 * provider-supplied summary. Do not render raw/private chain of thought.
 */
export default function ZoeThinkingPanel({ busy, phase, summary, commentary, statusMessage }: Readonly<{
  busy: boolean;
  phase: ZoeThinkingPhase;
  summary: string;
  commentary?: string;
  /** Caller-owned durable status, not model-generated progress. */
  statusMessage?: string;
}>) {
  const activity = deriveZoeThinkingActivity({ busy, phase, summary, commentary });
  if (!activity.visible) return null;
  const { cleaned, message } = activity;
  const phaseMessage = busy && statusMessage ? statusMessage : message;

  return (
    <section className={styles.panel} aria-label="Zoé work activity"
      data-state={activity.state}>
      <div className={styles.head}>
        <span className={busy ? styles.activity : styles.success} aria-hidden="true">
          {busy ? (statusMessage || phase==="checking" ? <span className={styles.orbit} /> : <ZoeActivityIcon name={phase==="build_verification"?"verify":phase==="model_requested"?"code":"brain"}/>) : <ZoeActivityIcon name="success"/>}
        </span>
        <div className={styles.content}>
          <span className={styles.phase} role="status" aria-live="polite" aria-atomic="true">
            <span key={phaseMessage} className={`${styles.phaseText}${busy ? ` ${activityStyles.shimmer}` : ""}`}>{phaseMessage}</span>
          </span>
        </div>
      </div>
      {busy && activity.commentary ? (
        <div className={`${activityStyles.historyCommentary} ${activityStyles.liveCommentary} ${activityStyles.iconRow}`} aria-label="Model-supplied public commentary">
          <ZoeActivityIcon name="commentary" />
          <div className={activityStyles.iconContent}><MathMarkdown content={activity.commentary} className={messageStyles.markdown} allowImages={false} /></div>
        </div>
      ) : null}
      {busy && cleaned && !activity.commentary ? (
        <div className={`${styles.liveText} ${activityStyles.liveSummary} ${activityStyles.iconRow}`} aria-live="off" aria-label="Model-supplied activity summary">
          <ZoeActivityIcon name="commentary" />
          <div className={activityStyles.iconContent}><MathMarkdown content={cleaned} allowImages={false} /></div>
        </div>
      ) : null}
      {!busy && cleaned ? (
        <details className={styles.details}>
          <summary>Activity details</summary>
          <div className={`${styles.richSummary} ${activityStyles.iconRow}`}><ZoeActivityIcon name="commentary" /><div className={activityStyles.iconContent}><MathMarkdown content={cleaned} allowImages={false} /></div></div>
          <small>Model-supplied summary, not private reasoning.</small>
        </details>
      ) : null}
    </section>
  );
}
