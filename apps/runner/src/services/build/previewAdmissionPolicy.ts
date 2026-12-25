import { ZoeBuildPreviewCapacityError } from "./zoeBuildPreviewCapacity.js";

type Waiter = { start(): void };

/** The one serialized startup owner. Waiting entries are physically removed on
 * cancellation/expiry instead of retaining a promise chain behind a slow start.
 * Running work owns its slot until it settles, including verified cleanup. */
export class PreviewStartCoordinator {
  private readonly waiting: Waiter[] = [];
  private executing = 0;
  constructor(private readonly maxAdmitted: number, private readonly maxWaitMs: number) {
    if (!Number.isSafeInteger(maxAdmitted) || maxAdmitted < 1 ||
        !Number.isSafeInteger(maxWaitMs) || maxWaitMs < 1) throw new Error("Invalid queue limits.");
  }

  private dispatch(): void {
    if (this.executing === 0) this.waiting.shift()?.start();
  }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new Error("Preview cancelled.");
    if (this.executing + this.waiting.length >= this.maxAdmitted)
      throw new ZoeBuildPreviewCapacityError("Runner is busy. Preview queue is full.");
    const deadline = performance.now() + this.maxWaitMs;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const timeoutError = () => new ZoeBuildPreviewCapacityError("Runner is busy. Preview wait timed out.");
      const detach = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const remove = (reason: Error) => {
        const index = this.waiting.indexOf(waiter);
        if (index < 0) return; // dispatched work retains ownership until settled
        this.waiting.splice(index, 1);
        detach();
        reject(reason);
        this.dispatch();
      };
      const onAbort = () => remove(new Error("Preview cancelled."));
      const waiter: Waiter = { start: () => {
        detach();
        if (signal?.aborted || performance.now() >= deadline) {
          reject(signal?.aborted ? new Error("Preview cancelled.") : timeoutError());
          this.dispatch();
          return;
        }
        this.executing = 1;
        const finish = () => { this.executing = 0; this.dispatch(); };
        // Cancellation in the dispatch-to-work microtask must not start work.
        void Promise.resolve().then(() => {
          if (signal?.aborted) throw new Error("Preview cancelled.");
          return work();
        }).then(value => { finish(); resolve(value); }, error => { finish(); reject(error); });
      }};
      this.waiting.push(waiter);
      timer = setTimeout(() => remove(timeoutError()), this.maxWaitMs);
      signal?.addEventListener("abort", onAbort, {once:true});
      this.dispatch();
    });
  }

  snapshot() {
    return {
      admitted: this.executing + this.waiting.length,
      executing: this.executing,
      waiting: this.waiting.length,
      limit: this.maxAdmitted,
      maxWaitMs: this.maxWaitMs,
    } as const;
  }

  resetForTests() {
    if (this.waiting.length !== 0 || this.executing !== 0) throw new Error("Cannot reset active preview admissions.");
  }
}
