import { lstatSync, type Stats } from "node:fs";
import { dirname } from "node:path";

// Mounted read-only in the Learning service, never in student sandboxes.
export const LEARNING_RELEASE_MARKER = "/run/learning-release-admission/open";
export const LEARNING_RELEASE_MAINTENANCE = "Learning Runner maintenance is active.";
export type LearningReleaseState = "open" | "closed" | "invalid" | "not-applicable";

type MarkerStat = Pick<Stats, "isDirectory" | "isFile" | "uid" | "mode" | "nlink" | "size">;
type Stat = (path: string) => MarkerStat;

export function learningReleaseMarkerState(marker: string, stat: Stat = lstatSync): LearningReleaseState {
  try {
    const directory = stat(dirname(marker));
    if (!directory.isDirectory() || directory.uid !== 0 || (directory.mode & 0o7777) !== 0o755) return "invalid";
    try {
      const entry = stat(marker);
      return entry.isFile() && entry.uid === 0 && entry.nlink === 1 && entry.size === 0 &&
        (entry.mode & 0o7777) === 0o644 ? "open" : "invalid";
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "closed" : "invalid";
    }
  } catch { return "invalid"; }
}

export function learningReleaseRequired(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV === "production" && env.RUNNER_EXECUTION_POOL === "zoeskoul-learning";
}

/** Starts admitted before closure remain counted until their entire promise
 * settles, including the per-owner queue and any failed-start cleanup. No
 * await between the filesystem observation and acquisition of the permit. */
export class LearningReleaseAdmission {
  private pending = 0;
  private readonly state: () => LearningReleaseState;
  constructor(state: () => LearningReleaseState) { this.state = state; }

  async run<T>(task: () => Promise<T>): Promise<T> {
    const state = this.state();
    if (state === "not-applicable") return task();
    if (state !== "open") throw new Error(LEARNING_RELEASE_MAINTENANCE);
    this.pending += 1;
    try { return await task(); }
    finally { this.pending -= 1; }
  }

  snapshot(stats: {active: number; pendingStartsGlobal: number; total: number}) {
    const state = this.state();
    return {schema: 1, state, startsInFlight: this.pending,
      activeSessions: stats.active, pendingSessionSlots: stats.pendingStartsGlobal,
      retainedSessions: stats.total,
      // Not a restart authorization. Host resource/transport and cleanup
      // proofs are additional requirements, even when this is true.
      sessionRegistryIdle: state === "closed" && this.pending === 0 && stats.active === 0 &&
        stats.pendingStartsGlobal === 0 && stats.total === 0};
  }
}

export const learningReleaseAdmission = new LearningReleaseAdmission(() =>
  learningReleaseRequired(process.env) ? learningReleaseMarkerState(LEARNING_RELEASE_MARKER) : "not-applicable");
