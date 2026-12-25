import { ZOEBUILD_PREVIEW_CAPACITY } from "@zoeskoul/build-executor-contracts";
/** Process-local, runner-owned admission for ZoeBuild TanStack previews. */
// An unreviewed installation retains the historical conservative ceiling.
export const UNREVIEWED_PREVIEW_SLOT_LIMIT = ZOEBUILD_PREVIEW_CAPACITY.unreviewedSlots;

export class ZoeBuildPreviewCapacityError extends Error {
  constructor(message = "Runner is busy. Preview capacity is temporarily full.") {
    super(message);
    this.name = "ZoeBuildPreviewCapacityError";
  }
}

/** Distinct from global capacity: do not queue or evict another project. */
export class ZoeBuildPreviewOwnerLimitError extends ZoeBuildPreviewCapacityError {
  constructor(limit: number) {
    super(`Too many active sessions. Stop an existing preview before starting another (limit: ${limit}).`);
    this.name = "ZoeBuildPreviewOwnerLimitError";
  }
}

/** Operator-reviewed resources dedicated to previews, AFTER other workloads
 * and host reserves are accounted for. Budget every slot at the larger of
 * install and runtime memory bounds, even though cold starts are serialized.
 * Existing global/per-actor limits and disk/workspace guards still apply. */
export function resolveZoeBuildPreviewSlotLimit(input: Readonly<{
  memoryBudgetMiB?: string; cpuBudgetMillis?: string;
  installMemoryBytes: number; runtimeMemoryBytes: number; cpuQuota: number;
  globalLimit: number;
}>): number {
  const positive = (v: number) => Number.isSafeInteger(v) && v > 0;
  if (![input.installMemoryBytes,input.runtimeMemoryBytes,input.cpuQuota,input.globalLimit].every(positive))
    throw new Error("Invalid preview sandbox resource policy.");
  const {memoryBudgetMiB,cpuBudgetMillis}=input;
  if (memoryBudgetMiB===undefined && cpuBudgetMillis===undefined) return UNREVIEWED_PREVIEW_SLOT_LIMIT;
  const parse=(v:string|undefined)=>{
    if (!v || !/^[1-9][0-9]{0,7}$/.test(v) || !positive(Number(v)))
      throw new ZoeBuildPreviewCapacityError("Runner is busy. Preview resource budget requires review.");
    return Number(v);
  };
  const memory=parse(memoryBudgetMiB)*1024*1024;
  const cpu=parse(cpuBudgetMillis);
  const slotMemory=Math.max(input.installMemoryBytes,input.runtimeMemoryBytes);
  // Docker quota uses a 100000 microsecond period; 1000m = one CPU.
  const slotCpu=Math.ceil(input.cpuQuota/100);
  return Math.min(input.globalLimit,Math.floor(memory/slotMemory),Math.floor(cpu/slotCpu));
}

/** Include both starting reservations and live containers to close startup races. */
export function assertZoeBuildPreviewCapacity(livePreviewCount:number,pendingStartCount:number,
  limit:number=UNREVIEWED_PREVIEW_SLOT_LIMIT):void {
  if (![livePreviewCount,pendingStartCount,limit].every(v=>Number.isSafeInteger(v)&&v>=0))
    throw new Error("Invalid ZoeBuild preview admission counters.");
  if (livePreviewCount+pendingStartCount>=limit) throw new ZoeBuildPreviewCapacityError();
}
