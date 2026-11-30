type AssistantPhase = "context_read" | "intent_transport" | "answer_transport" | "edit_transport";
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
    console.info("[ZOE-AI-PERF]", JSON.stringify({phase,
      ...(trace.requestId === undefined ? {} : {requestId: trace.requestId}),
      ...(trace.stepIndex === undefined ? {} : {stepIndex: trace.stepIndex}),
      outcome: resolved ? "resolved" : "rejected",
      elapsedMs: Math.max(0, Math.round(performance.now() - start)),
    }));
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
