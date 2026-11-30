/** Real client-observable apply stages; never infer worker-internal progress. */
export const ZOE_APPLY_STAGE_LABELS = {
  prepare: "Checking the saved version and conversation…",
  "verify-save": "Validating and saving your changes…",
  hydrate: "Loading and checking the saved files…",
  receipt: "Saving the completion message…",
} as const;
export type ZoeApplyStage = keyof typeof ZOE_APPLY_STAGE_LABELS;
type Outcome = "completed" | "failed";
type Timing = Readonly<{stage: ZoeApplyStage; outcome: Outcome; elapsedMs: number}>;

export function createZoeApplyProgress(input: {
  now: () => number;
  onStage: (stage: ZoeApplyStage) => void;
  report: (timing: Timing) => void;
}) {
  let active: {stage: ZoeApplyStage; started: number} | null = null;
  let finished = false;
  function close(outcome: Outcome) {
    if (!active) return;
    const timing = {stage: active.stage, outcome, elapsedMs: Math.max(0, Math.round(input.now() - active.started))};
    active = null;
    // Telemetry is not an authority and cannot fail an otherwise valid apply.
    try { input.report(timing); } catch { /* best effort */ }
  }
  return {
    begin(stage: ZoeApplyStage) {
      if (finished) return;
      close("completed");
      active = {stage, started: input.now()};
      input.onStage(stage);
    },
    finish(outcome: Outcome) {
      if (finished) return;
      finished = true;
      close(outcome);
    },
  };
}
