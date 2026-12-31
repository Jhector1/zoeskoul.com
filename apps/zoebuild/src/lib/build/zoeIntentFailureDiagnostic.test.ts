import { describe, expect, it } from "vitest";
import { diagnoseZoeIntentFailure as diagnose } from "./zoeIntentFailureDiagnostic";
import {parseZoeSemanticIntent} from "./zoeSemanticIntent";
import { readFileSync } from "node:fs";

const route = readFileSync(new URL("./zoeAssistantIntentService.ts", import.meta.url),"utf8");
describe("E17L.5 bounded intent diagnostics and no double-spend retry", () => {
  it("labels invalid model reply after dispatch without exposing reply content", () => {
    expect(diagnose(new Error("BUILD_INTENT_INVALID"),"response_validation"))
      .toEqual({phase:"response_validation",category:"MODEL_REPLY_CONTRACT_INVALID"});
  });
  it("identifies invalid contract fields without logging rejected values", () => {
    const base = {action:"edit",pagePath:"/",provider:"",reply:"",runtimeSupport:"supported",conversationMode:"act"};
    for (const [change,field] of [
      [{action:"SECRET"},"action"], [{pagePath:"/../SECRET"},"page_path"],
      [{provider:"SECRET"},"action_provider_scope"], [{reply:null},"reply"],
      [{conversationMode:"SECRET"},"conversation_mode"], [{runtimeSupport:"SECRET"},"runtime_support"],
      [{action:"answer"},"action_page_scope"],
    ] as const) {
      let failure: unknown;
      try {parseZoeSemanticIntent({...base,...change});} catch(error) {failure=error;}
      const diagnostic=diagnose(failure,"response_validation");
      expect(diagnostic).toEqual({phase:"response_validation",category:"MODEL_REPLY_CONTRACT_INVALID",contractField:field});
      expect(JSON.stringify(diagnostic)).not.toContain("SECRET");
    }
  });
  it("labels provider status without exposing remote error body or API keys", () => {
    const error = new Error("OpenAI Responses API request failed (429): SECRET/remote error");
    expect(JSON.stringify(diagnose(error,"model_request"))).toBe('{"phase":"model_request","category":"MODEL_HTTP_429"}');
  });
  it("preserves existing canonical metering error codes, not nested causes", () => {
    const error = {name:"MeteredAiJsonError",code:"AI_METERING_PROVIDER_OUTCOME_UNKNOWN", message:"secret"};
    expect(diagnose(error,"model_request").category).toBe("AI_METERING_PROVIDER_OUTCOME_UNKNOWN");
    expect(diagnose({name:"MeteredAiJsonError",code:"SECRET"},"model_request").category).toBe("METERED_REQUEST_FAILED");
  });
  it("keeps existing billing transport, operation identity, and ledger retry handling unchanged", () => {
    expect(route).toContain("requireZoeAiBillingOperationId({");
    expect(route).toContain("createZoeConversationTransport({userId:access.userId!");
    expect(route).not.toContain("createRequiredZoeBuildAssistantTransport");
    // The validation stage and safe classifier must be wired correctly.
    // Ignore whitespace and whether the diagnostic helper is inlined or assigned.
    expect(route).toMatch(/\bphase\s*=\s*["']response_validation["']\s*;/);
    expect(route).toMatch(/console\.error\(\s*["']\[ZoeBuild assistant intent\] failed["']\s*,\s*\{\s*requestId\s*,\s*\.\.\.diagnoseZoeIntentFailure\(\s*error\s*,\s*phase\s*\)\s*\}\s*\)\s*;/);
    expect(route).toContain('phase="model_request";');
    expect(route).not.toContain('console.error(error)');
  });
});

import {billingDenial,billingFailureReason,generationDenial} from "./zoeBillingDiagnostic";
describe("initial intent edit handoff",()=>{
  it("explains code-only denials without leaking private causes",()=>{
    expect(generationDenial("BUILD_AI_BILLING_NOT_READY")).toContain("saved work");
    expect(generationDenial("V1_FREE_FUNDING_CONFLICT")).toContain("original funding");
    expect(generationDenial("BUILD_AI_ACCESS_UNAVAILABLE")).toContain("allowance");
    expect(generationDenial("BUILD_PREPARATION_INVALID")).toContain("workspace");
    expect(route).toContain("payload?.message??generationDenial(payload?.code)");
    expect(route).not.toContain("The authorized request could not continue");
  });
  it("logs only allowlisted codes and reserves the detailed cause for operators",()=>{
    const error=Object.assign(Error("SECRET"),{code:"AI_BILLING_PROVIDER_KEY_MISSING"});
    expect(billingFailureReason(error)).toBe(error.code);
    const denial=billingDenial(error);
    expect(denial?.code).toBe("BUILD_AI_BILLING_NOT_READY");
    expect(JSON.stringify(denial)).not.toMatch(/KEY_MISSING|SECRET/);
    expect(billingFailureReason(Error("AI_BILLING_SECRET"))).toBe("UNCLASSIFIED_FAILURE");
    expect(billingDenial(Error("AI_METERING_PROVIDER_OUTCOME_UNKNOWN"))).toBeNull();
  });
});
