type AssistantPhase = "context_read" | "intent_transport" | "answer_transport" | "edit_transport"
  | "execution_fence" | "standalone_scope" | "funding_authority" | "activity_write"
  | "model_step_total" | "model_activity_drain" | "between_model_steps" | "checkpoint_write"
  | "draft_authoring" | "dependency_prepare" | "compiler_preflight" | "migration_observe"
  | "migration_execute" | "runtime_verify" | "development_promotion" | "generation_total"
  | "candidate_recheck" | "candidate_project_read" | "candidate_checkpoint_read";

/** All durations are inclusive. Never add nested spans to compute wall time. */
export function recordZoeAssistantElapsed(phase: AssistantPhase, elapsedMs: number,
  trace: Trace = {}, outcome: "resolved" | "rejected" = "resolved"): void {
  if (process.env.NODE_ENV !== "development") return;
  console.info("[ZOE-AI-PERF]", JSON.stringify({phase,
    ...(trace.requestId === undefined ? {} : {requestId: trace.requestId}),
    ...(trace.stepIndex === undefined ? {} : {stepIndex: trace.stepIndex}),
    outcome, elapsedMs: Math.max(0, Math.round(elapsedMs)),
  }));
}
type Trace = Readonly<{requestId?: string; stepIndex?: number}>;

/** Development-only elapsed time for the existing operation, including any
 * metering inside the transport. Never include inputs, outputs or error text. */
export async function measureZoeAssistantPhase<T>(phase: AssistantPhase,
  run: () => Promise<T>, trace: Trace = {}): Promise<T> {
  if (process.env.NODE_ENV !== "development") return run();
  const start = performance.now();
  let resolved = false;
  try {
    const result = await run();
    resolved = true;
    return result;
  } finally {
    recordZoeAssistantElapsed(phase, performance.now() - start, trace, resolved ? "resolved" : "rejected");
  }
}

/** Start an independent read immediately. Attach both handlers immediately so
 * a failed or canceled speculative read cannot produce an unhandled rejection
 * when the durable chat write fails or the user stops before consuming it. */
export function startZoeAssistantPreflight<T>(read: () => Promise<T>): () => Promise<T> {
  const settled = Promise.resolve().then(read).then(
    value => ({ok: true as const, value}),
    error => ({ok: false as const, error}),
  );
  return async () => {
    const result = await settled;
    if (!result.ok) throw result.error;
    return result.value;
  };
}
