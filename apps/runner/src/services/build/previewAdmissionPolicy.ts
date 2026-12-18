import { ZoeBuildPreviewCapacityError } from "./zoeBuildPreviewCapacity.js";

/** Limits both pending connections and how long they may wait for startup.
 * The request at the front owns the queue until it finishes, including Docker
 * cleanup. Timed-out waiters release only their own place in the queue.
 */
export class PreviewStartCoordinator {
  private tail: Promise<void> = Promise.resolve();
  private admitted = 0;
  private executing = 0;
  constructor(private readonly maxAdmitted: number, private readonly maxWaitMs: number) {
    if (!Number.isSafeInteger(maxAdmitted) || maxAdmitted < 1 ||
        !Number.isSafeInteger(maxWaitMs) || maxWaitMs < 1) throw new Error("Invalid queue limits.");
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.admitted >= this.maxAdmitted)
      throw new ZoeBuildPreviewCapacityError("Runner is busy. Preview queue is full.");
    this.admitted += 1;
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    const ahead = this.tail;
    this.tail = ahead.then(() => turn);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ahead,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new ZoeBuildPreviewCapacityError("Runner is busy. Preview wait timed out.")),
            this.maxWaitMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      this.executing += 1;
      try { return await work(); }
      finally { this.executing = Math.max(0, this.executing - 1); }
    } finally {
      if (timer) clearTimeout(timer);
      release();
      this.admitted -= 1;
    }
  }

  snapshot() {
    return {
      admitted: this.admitted,
      executing: this.executing,
      waiting: Math.max(0, this.admitted - this.executing),
      limit: this.maxAdmitted,
      maxWaitMs: this.maxWaitMs,
    } as const;
  }

  resetForTests() {
    if (this.admitted !== 0 || this.executing !== 0) throw new Error("Cannot reset active preview admissions.");
    this.tail = Promise.resolve();
  }
}
