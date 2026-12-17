import { describe, expect, it } from "vitest";
import { v1FreeModelMatches, v1FreeMonthlyWindow, V1_FREE_FAST_MODEL } from "./v1PlanCapabilityPolicy";

describe("V1 shared model identity and funding window",()=>{
  it("pins Free to an exact fast-model identity without fallback",()=>{
    expect(v1FreeModelMatches(V1_FREE_FAST_MODEL)).toBe(true);
    expect(v1FreeModelMatches({provider:"openai",model:"gpt-6.1-sol"})).toBe(false);
    expect(v1FreeModelMatches({provider:"other",model:V1_FREE_FAST_MODEL.model})).toBe(false);
  });
  it("uses stable UTC windows and expires at the next month",()=>{
    const first=v1FreeMonthlyWindow(new Date("2026-11-01T00:00:00Z"));
    const last=v1FreeMonthlyWindow(new Date("2026-11-30T23:59:59.999Z"));
    expect(first).toEqual(last);
    expect(first.periodKey).toBe("2026-11");
    expect(first.expiresAt.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(v1FreeMonthlyWindow(first.expiresAt).periodKey).toBe("2026-12");
    expect(v1FreeMonthlyWindow(new Date("2026-12-31T23:59:59Z")).expiresAt.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(v1FreeMonthlyWindow(new Date("2028-02-29T23:59:59Z")).expiresAt.toISOString()).toBe("2028-03-01T00:00:00.000Z");
    expect(()=>v1FreeMonthlyWindow(new Date(NaN))).toThrow("V1_FREE_PERIOD_INVALID");
  });
});
