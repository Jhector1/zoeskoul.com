import { describe, expect, it } from "vitest";
import type { BuilderPaidAccess } from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import { projectV1PlanPolicy, v1FreeModelMatches, v1FreeMonthlyWindow, v1PlanCapabilityAllowed, V1_FREE_FAST_MODEL } from "./v1PlanCapabilityPolicy";

const paid=(packageKey:BuilderPaidAccess["packageKey"],features:BuilderPaidAccess["features"]):BuilderPaidAccess=>({packageKey,features,revisionId:"reviewed",periodEnd:new Date("2027-01-01T00:00:00Z")});
describe("V1 canonical plan capabilities",()=>{
  it("projects explicit Free eligibility as chat only",()=>{
    const free=projectV1PlanPolicy({kind:"eligible_free"});
    expect(free).toEqual({plan:"free",capabilities:["chat"],modelPolicy:"fast_only"});
    for(const action of ["website","image","video","publish","custom_domain","full_stack","database"] as const)
      expect(v1PlanCapabilityAllowed(free,action)).toBe(false);
    expect(v1PlanCapabilityAllowed(free,"chat")).toBe(true);
  });
  it("never converts missing paid proof or unavailable access to Free",()=>{
    for(const policy of [projectV1PlanPolicy({kind:"paid",access:null}),projectV1PlanPolicy({kind:"unavailable"})]){
      expect(policy.plan).toBe("unavailable");
      expect(policy.modelPolicy).toBe("none");
      expect(v1PlanCapabilityAllowed(policy,"chat")).toBe(false);
    }
  });
  it("uses the verified paid capabilities rather than a parallel tier table",()=>{
    const basic=projectV1PlanPolicy({kind:"paid",access:paid("basic",["website","image","publish","custom_domain"])});
    const middle=projectV1PlanPolicy({kind:"paid",access:paid("intermediate",["website","video","full_stack","database"])});
    const advanced=projectV1PlanPolicy({kind:"paid",access:paid("advanced",["website","video"]) });
    expect(basic.modelPolicy).toBe("reviewed_paid");
    expect(v1PlanCapabilityAllowed(basic,"chat")).toBe(true);
    expect(v1PlanCapabilityAllowed(basic,"video")).toBe(false);
    expect(v1PlanCapabilityAllowed(middle,"database")).toBe(true);
    expect(v1PlanCapabilityAllowed(advanced,"database")).toBe(false);
  });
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
