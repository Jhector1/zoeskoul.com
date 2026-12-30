import {WORKING_PREVIEW_MIN} from "@zoeskoul/build-executor-contracts";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
import {nextZoeTaskStatusPoll, ZOE_TASK_STATUS_POLL_MS, type SavedGenerationTask} from "./zoeSavedGenerationTasks";
import {readZoeTaskWatch, zoeTaskWatchRetryAfter} from "./zoeTaskWatch";

export const SNAPSHOT_TIMEOUT_MS = 3500;
// The server sends a snapshot at least every 12s plus a polling interval (up to 5s).
const HEARTBEAT_TIMEOUT_MS = 20_000;

export type ZoeTaskSnapshot = {
  tasks: SavedGenerationTask[];
  sourceVersion: number;
  executionState: "idle" | "running" | "stopping";
  executionId?: string | null;
  executionRevision?: string | null;
  executionContinuationRequested?: boolean;
  executionAutoApplyRequested?: boolean;
  executionStage?: string | null;
  initialGeneration?: unknown;
  initialQueued?: boolean;
  applicationRequested?: boolean;
  reauthorization?: unknown;
  working?: {baseVersion:number;cursor:number;sequence:number;latest:number;paths:string[]};
};

function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function parseSnapshot(value: unknown): ZoeTaskSnapshot {
  const data = value as ZoeTaskSnapshot & {ok?: boolean};
  if (data?.ok !== true || !count(data.sourceVersion) || data.sourceVersion >= WORKING_PREVIEW_MIN ||
      !Array.isArray(data.tasks) || !data.tasks.every(task => task && typeof task.id === "string" &&
        count(task.sourceVersion) && count(task.nextStep) && count(task.stagedFileCount) &&
        typeof task.phase === "string" && typeof task.updatedAt === "string" && typeof task.resumable === "boolean") ||
      !["idle", "running", "stopping"].includes(data.executionState) ||
      (data.executionState === "idle" ? data.executionId != null : !isZoeOperationUuid(data.executionId)) ||
      (data.executionRevision != null && typeof data.executionRevision !== "string"))
    throw Error("Invalid generation status");
  return data;
}

type Channel = "snapshot" | "watch";
export type TaskReadLimits = {snapshot: number; watch: number};

/** One reader at a time. A command receipt creates a new observer, but does
 * not reset the two server rate limits. No retry here can submit a command. */
export function observeZoeTasks(input: {
  projectId: string;
  signal: AbortSignal;
  limits: TaskReadLimits;
  onSnapshot: (snapshot: ZoeTaskSnapshot) => void;
  onUnavailable: () => void;
  renew: () => Promise<boolean>;
  request?: typeof fetch;
}) {
  const url = `/api/build/projects/${encodeURIComponent(input.projectId)}/assistant/tasks`;
  const {signal, limits} = input;
  const backoff = {snapshot: 0, watch: 0};
  const failures = {snapshot: 0, watch: 0};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: AbortController | undefined;
  let renewing = false;
  let renewed = false;

  function schedule(preferred: Channel, delay = 0) {
    if (signal.aborted) return;
    clearTimeout(timer);
    const other = preferred === "snapshot" ? "watch" : "snapshot";
    const now = Date.now();
    // While the stream is unavailable, keep observing via bounded GETs.
    const due = Math.max(now + delay, limits[preferred], backoff[preferred]);
    const fallback = Math.max(now + (preferred === "watch" ? ZOE_TASK_STATUS_POLL_MS : 0), limits[other], backoff[other]);
    const channel = due <= fallback ? preferred : other;
    timer = setTimeout(() => void read(channel), Math.min(due, fallback) - now);
  }

  async function read(channel: Channel) {
    if (signal.aborted) return;
    const reader = new AbortController();
    current = reader;
    const started = Date.now();
    const watch = channel === "watch";
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let retryAfter = 0;
    function arm(ms: number) {
      clearTimeout(deadline);
      deadline = setTimeout(() => reader.abort(), ms);
    }
    function publish(value: unknown) {
      reader.signal.throwIfAborted();
      const data = parseSnapshot(value);
      failures[channel] = 0;
      renewed = false;
      if (watch) arm(HEARTBEAT_TIMEOUT_MS);
      input.onSnapshot(data);
    }
    async function receive() {
      const response = await (input.request ?? fetch)(watch ? url + "?watch=1" : url,
        {credentials:"same-origin", cache:"no-store", signal:reader.signal});
      reader.signal.throwIfAborted();
      if (response.status === 401) return "unauthorized";
      if (!response.ok) {
        retryAfter = zoeTaskWatchRetryAfter(response.headers.get("Retry-After"));
        throw Error("Generation status unavailable");
      }
      if (watch) {
        await readZoeTaskWatch(response, async value => publish(value), reader.signal);
        // A proxy may cleanly close after one frame. Avoid a hot reconnect loop.
        if (Date.now() - started < ZOE_TASK_STATUS_POLL_MS) throw Error("Generation stream closed early");
      } else publish(await response.json());
    }
    try {
      arm(SNAPSHOT_TIMEOUT_MS);
      // Also bound decoders/transports that do not cooperate with cancellation.
      const outcome = await Promise.race([receive(), new Promise<never>((_, reject) =>
        reader.signal.addEventListener("abort", () => reject(reader.signal.reason), {once:true}))]);
      if (current !== reader) return;
      if (outcome === "unauthorized") {
        clearTimeout(deadline);
        input.onUnavailable();
        if (!renewed) {
          renewing = renewed = true;
          const ok = await input.renew().finally(() => { renewing = false; });
          if (current !== reader) return;
          if (ok) { backoff.snapshot = 0; schedule("snapshot"); return; }
        }
        // A second 401 or failed renewal affects both channels. Back off
        // before another renewal, even if the other channel has spare quota.
        renewed = false;
        backoff.watch = Date.now() + ZOE_TASK_STATUS_POLL_MS;
        backoff.snapshot = backoff.watch;
        schedule("snapshot");
        return;
      }
      schedule("watch", watch ? 250 : 0);
    } catch {
      if (current !== reader || signal.aborted) return;
      input.onUnavailable();
      const delay = nextZoeTaskStatusPoll({active:false, refreshPending:true,
        failures: ++failures[channel], retryAfterMs:retryAfter})!;
      backoff[channel] = Date.now() + delay;
      if (retryAfter) limits[channel] = Date.now() + retryAfter;
      schedule(watch ? "snapshot" : "watch");
    } finally {
      clearTimeout(deadline);
      if (current === reader) current = undefined;
    }
  }

  function retry(explicit = false) {
    if (signal.aborted || renewing) return;
    // An explicit Retry or renewed session may skip a network backoff, never Retry-After.
    if (explicit) backoff.snapshot = 0;
    const old = current;
    current = undefined;
    old?.abort();
    schedule("snapshot");
  }
  signal.addEventListener("abort", () => {
    clearTimeout(timer);
    current?.abort();
    current = undefined;
  }, {once:true});
  schedule("snapshot");
  return retry;
}
