import {describe,expect,it} from "vitest";
import type { ZoeBuildVerifiedAttemptPolicy } from "./verifiedAiCreditReservationPolicy";
import {boundReviewedProjectTextPolicy,projectTextBounds} from "./projectTextPolicyBounds";

const policy={maxCombinedInputTokens:272_000,maxOutputTokens:16_384,maxBillableOutputTokens:16_384,
  evidence:{provider:"openai",model:"gpt-6-luna"},pricingVersionId:"fixture",conversion:{versionId:"fixture"},pricingCatalog:[{id:"fixture",provider:"openai",model:"gpt-6-luna"}]} as unknown as ZoeBuildVerifiedAttemptPolicy;
describe("V1 purpose-bound text approval",()=>{
  it("narrows short requests without changing the reviewed profile or its accounting identity",()=>{
    const short=boundReviewedProjectTextPolicy(policy,"short_text");
    expect(short).toMatchObject({...projectTextBounds("short_text"),maxBillableOutputTokens:4096});
    expect(short.pricingCatalog).toBe(policy.pricingCatalog);expect(short.conversion).toBe(policy.conversion);expect(short.evidence).toBe(policy.evidence);
    expect(policy.maxOutputTokens).toBe(16384);expect(policy.maxCombinedInputTokens).toBe(272000);
  });
  it("retains the full approved agent envelope",()=>expect(boundReviewedProjectTextPolicy(policy,"agent_step")).toEqual(policy));
  it("never expands a smaller approval",()=>{
    const smaller={...policy,maxCombinedInputTokens:5000,maxOutputTokens:512,maxBillableOutputTokens:512};
    for(const purpose of ["short_text","agent_step"] as const)expect(boundReviewedProjectTextPolicy(smaller,purpose)).toEqual(smaller);
  });
  it.each([{maxCombinedInputTokens:272001},{maxCombinedInputTokens:0},{maxCombinedInputTokens:1.5},{maxOutputTokens:0,maxBillableOutputTokens:0},{maxOutputTokens:16385,maxBillableOutputTokens:16385},{maxBillableOutputTokens:16385},{evidence:{...policy.evidence,model:"unreviewed"}},{evidence:{...policy.evidence,provider:"gemini"}}])("rejects unsupported approval %o",override=>{
    expect(()=>boundReviewedProjectTextPolicy({...policy,...override} as ZoeBuildVerifiedAttemptPolicy,"short_text")).toThrow("AI_PROJECT_TEXT_POLICY_OUT_OF_SCOPE");
  });
});
