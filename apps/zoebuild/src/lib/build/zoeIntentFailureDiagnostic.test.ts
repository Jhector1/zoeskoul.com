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
    expect(route).toContain("createZoeConversationTransport()");
    expect(route).not.toContain("createRequiredZoeBuildAssistantTransport");
    // The validation stage and safe classifier must be wired correctly.
    // Ignore whitespace and whether the diagnostic helper is inlined or assigned.
    expect(route).toMatch(/\bphase\s*=\s*["']response_validation["']\s*;/);
    expect(route).toMatch(/console\.error\(\s*["']\[ZoeBuild assistant intent\] failed["']\s*,\s*\{\s*requestId\s*,\s*\.\.\.diagnoseZoeIntentFailure\(\s*error\s*,\s*phase\s*\)\s*\}\s*\)\s*;/);
    expect(route).toContain('phase="model_request";');
    expect(route).not.toContain('console.error(error)');
  });
});
