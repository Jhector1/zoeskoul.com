import { describe, expect, it } from "vitest";
import { mayHydratePreparedDependencySource, mayHydrateObservedSavedHead } from "./preparedDependencyReplayPolicy";

describe("K20D2A trusted dependency preparation handoff", () => {
  it("keeps ordinary 409 reconciliation strictly monotonic", () => {
    expect(mayHydratePreparedDependencySource(80, 80)).toBe(false);
    expect(mayHydratePreparedDependencySource(80, 81)).toBe(true);
    expect(mayHydratePreparedDependencySource(81, 80)).toBe(false);
  });
  it("permits equal CAS solely after a verified preparation callback", () => {
    expect(mayHydratePreparedDependencySource(80, 80, true)).toBe(true);
    expect(mayHydratePreparedDependencySource(81, 80, true)).toBe(false);
    expect(mayHydratePreparedDependencySource(80, 81, true)).toBe(true);
  });
  it("rejects invalid and fractional source tokens", () => {
    for (const value of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(mayHydratePreparedDependencySource(value, 80, true)).toBe(false);
      expect(mayHydratePreparedDependencySource(80, value, true)).toBe(false);
    }
  });
});

describe("worker-owned saved head",()=>{
  it("admits first save only on observed monotonic commit",()=>{
    expect(mayHydrateObservedSavedHead(0,1,1)).toBe(true);
    expect(mayHydrateObservedSavedHead(0,1,2)).toBe(true);
    expect(mayHydrateObservedSavedHead(0,1,0)).toBe(false);
    expect(mayHydratePreparedDependencySource(0,1,true)).toBe(false);
  });
  it("rejects stale, equal and invalid observed or fetched tokens",()=>{
    for(const [before,observed,fetched] of [[2,2,3],[2,1,3],[2,4,3],[0,0,1],[-1,1,1],[0,1.5,2],[0,1,NaN],[0,1,Infinity]])
      expect(mayHydrateObservedSavedHead(before!,observed!,fetched!)).toBe(false);
  });
});
