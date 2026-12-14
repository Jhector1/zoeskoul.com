import {describe,expect,it} from "vitest";
import {BUILDER_FREE_STORAGE_BYTES,builderFreeMonthlyWindow,existingBuilderFreeMonthlyUnits} from "./platformBuilderFreePolicy";
describe("V1 Free funding policy",()=>{
 it("preserves the existing 1 GiB storage baseline until storage policy cutover",()=>{
  expect(BUILDER_FREE_STORAGE_BYTES).toBe(1024n**3n);
 });
 it("honors previously issued whole-credit quantities, regardless of later policy changes",()=>{
  expect(existingBuilderFreeMonthlyUnits(50000n)).toBe(50000n);
  expect(existingBuilderFreeMonthlyUnits(30000n)).toBe(30000n);
  expect(existingBuilderFreeMonthlyUnits(40000n)).toBe(40000n);
  for(const invalid of [0n,-1000n,1001n,9223372036854776000n])expect(()=>existingBuilderFreeMonthlyUnits(invalid)).toThrow("V1_FREE_MONTHLY_GRANT_INVALID");
 });
 it("uses the same UTC period across a leap February",()=>{
  const a=builderFreeMonthlyWindow(new Date("2028-02-01T00:00:00Z"));
  expect(builderFreeMonthlyWindow(new Date("2028-02-29T23:59:59.999Z"))).toEqual(a);
  expect(a).toEqual({periodKey:"2028-02",startsAt:new Date("2028-02-01T00:00:00Z"),expiresAt:new Date("2028-03-01T00:00:00Z")});
 });
 it("changes period at UTC midnight even across a local date boundary",()=>{
  const a=builderFreeMonthlyWindow(new Date("2026-12-31T18:00:00-06:00"));
  expect(a.periodKey).toBe("2027-01");expect(a.expiresAt.toISOString()).toBe("2027-02-01T00:00:00.000Z");
 });
 it("rejects invalid clocks",()=>expect(()=>builderFreeMonthlyWindow(new Date(NaN))).toThrow("V1_FREE_PERIOD_INVALID"));
});
