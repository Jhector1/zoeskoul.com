import { describe, expect, it } from "vitest";
import {
  assertZoeBuildPreviewCapacity,
  ZoeBuildPreviewCapacityError,
  UNREVIEWED_PREVIEW_SLOT_LIMIT,
  resolveZoeBuildPreviewSlotLimit,
} from "./zoeBuildPreviewCapacity.js";

describe("ZoeBuild preview capacity", () => {
  it("starts with exactly one available slot", () => {
    expect(UNREVIEWED_PREVIEW_SLOT_LIMIT).toBe(1);
    expect(() => assertZoeBuildPreviewCapacity(0, 0)).not.toThrow();
  });
  it("rejects another start while a live preview occupies the slot", () => {
    expect(() => assertZoeBuildPreviewCapacity(1, 0)).toThrow(ZoeBuildPreviewCapacityError);
  });
  it("rejects a racing start while another preview is preparing", () => {
    expect(() => assertZoeBuildPreviewCapacity(0, 1)).toThrow(ZoeBuildPreviewCapacityError);
  });
  it("releases capacity after the runtime's cleanup removes the preview", () => {
    expect(() => assertZoeBuildPreviewCapacity(1, 0)).toThrow();
    expect(() => assertZoeBuildPreviewCapacity(0, 0)).not.toThrow();
  });
  it("handles over-capacity counts and maps contention to the existing 429 handler", () => {
    expect(() => assertZoeBuildPreviewCapacity(2, 2)).toThrow(/Runner is busy/);
  });
  it("derives reviewed capacity from both resources and the global limit",()=>{
    const base={installMemoryBytes:1024*1048576,runtimeMemoryBytes:384*1048576,cpuQuota:100000,globalLimit:3};
    expect(resolveZoeBuildPreviewSlotLimit(base)).toBe(1);
    expect(resolveZoeBuildPreviewSlotLimit({...base,memoryBudgetMiB:"2048",cpuBudgetMillis:"3000"})).toBe(2);
    expect(resolveZoeBuildPreviewSlotLimit({...base,memoryBudgetMiB:"4096",cpuBudgetMillis:"2000"})).toBe(2);
    expect(resolveZoeBuildPreviewSlotLimit({...base,memoryBudgetMiB:"4096",cpuBudgetMillis:"4000"})).toBe(3);
    expect(resolveZoeBuildPreviewSlotLimit({...base,memoryBudgetMiB:"512",cpuBudgetMillis:"1000"})).toBe(0);
    expect(()=>resolveZoeBuildPreviewSlotLimit({...base,memoryBudgetMiB:"2048"})).toThrow(ZoeBuildPreviewCapacityError);
    expect(()=>resolveZoeBuildPreviewSlotLimit({...base,memoryBudgetMiB:"2048",cpuBudgetMillis:"NaN"})).toThrow(ZoeBuildPreviewCapacityError);
    expect(()=>assertZoeBuildPreviewCapacity(1,0,2)).not.toThrow();
    expect(()=>assertZoeBuildPreviewCapacity(1,1,2)).toThrow(ZoeBuildPreviewCapacityError);
  });
  it("fails closed for invalid counters", () => {
    for (const pair of [[-1,0],[0,-1],[0,0.5],[NaN,0],[Infinity,0]] as const) {
      expect(() => assertZoeBuildPreviewCapacity(pair[0],pair[1])).toThrow(/Invalid/);
    }
  });
});
