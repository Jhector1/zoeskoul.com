/**
 * Pure presentation state for the event-driven Zoé activity panel.
 * This is not reasoning, provider progress or an entitlement decision.
 * Keep it JSX-free so the ZoeBuild unit suite can exercise the state logic
 * without changing its existing Next.js TSX build pipeline.
 */
import {publicZoeActivityText} from "@/lib/build/zoePublicActivityText";

export type ZoeThinkingPhase = "checking" | "model_requested" | "build_verification" | "proposal_validated";

const phaseLabel: Readonly<Record<ZoeThinkingPhase, string>> = {
  checking: "Checking the current project",
  model_requested: "Preparing the requested changes",
  build_verification: "Verifying the candidate in the isolated runner",
  proposal_validated: "Changes are ready to review",
};

export function deriveZoeThinkingActivity(input: Readonly<{
  busy: boolean;
  phase: ZoeThinkingPhase;
  summary: string;
  commentary?: string;
}>) {
  const cleaned = publicZoeActivityText(input.summary,12_000) ?? "";
  // Commentary is not a phase, a receipt, or private reasoning. Show only
  // the last genuine update during model work, never during verification/save.
  const commentary = input.busy && input.phase === "model_requested"
    ? publicZoeActivityText(input.commentary) ?? "" : "";
  const ready = !input.busy && input.phase === "proposal_validated";
  // A local submission/observation ending is not a terminal generation outcome.
  // Durable chat receipts, saved tasks and explicit error notices own outcomes.
  const message = input.busy ? phaseLabel[input.phase]
    : ready ? "Changes are ready to review" : "";
  return {
    visible: input.busy || (ready && cleaned.length > 0),
    ready,
    message,
    eyebrow: input.busy ? "Zoé is working" : ready ? "Proposal ready" : "",
    state: input.busy ? "active" as const : ready ? "ready" as const : "idle" as const,
    cleaned,
    commentary,
    summaryPreview: cleaned.replace(/\s+/g, " "),
  };
}
