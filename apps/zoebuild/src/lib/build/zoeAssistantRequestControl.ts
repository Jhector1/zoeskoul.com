export type ZoeAssistantRequestPhase = "generating" | "stopping" | "saving";

/** Cancellation is valid only before a source mutation is handed off. */
export function createZoeAssistantRequestControl() {
  const controller = new AbortController();
  let saving = false;
  return {
    signal: controller.signal,
    cancel(): boolean {
      if (saving || controller.signal.aborted) return false;
      controller.abort();
      return true;
    },
    check(): void {
      controller.signal.throwIfAborted();
    },
    beginSave(): void {
      controller.signal.throwIfAborted();
      saving = true;
    },
  };
}
