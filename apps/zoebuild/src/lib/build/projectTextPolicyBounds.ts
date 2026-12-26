import type { BuildModelCandidate } from "@zoeskoul/build-routing";
import type { ZoeBuildVerifiedAttemptPolicy } from "./verifiedAiCreditReservationPolicy";

/** One V1 text model and transport envelope. These are bounds, not pricing
 * evidence or permission to dispatch. The operator registry and ledger remain
 * independently authoritative. A short operation never inherits the agent cap. */
export const PROJECT_TEXT_CANDIDATE = Object.freeze({
  provider: "openai", model: "gpt-6-luna", tier: "economy",
  reason: "Bounded V1 project text generation",
} as const satisfies BuildModelCandidate);
export type ProjectTextPurpose = "short_text" | "agent_step";
const SHORT = Object.freeze({ maxCombinedInputTokens: 20_000, maxOutputTokens: 4_096 });
const AGENT = Object.freeze({ maxCombinedInputTokens: 272_000, maxOutputTokens: 16_384 });
export function projectTextBounds(purpose: ProjectTextPurpose) {
  return purpose === "agent_step" ? AGENT : SHORT;
}

/** Only narrow an already reviewed policy; never increase a reviewed limit or
 * change prices, conversion, effective time, or evidence. The meter derives
 * and reserves the cost from the narrowed policy before dispatch. */
export function boundReviewedProjectTextPolicy(policy: ZoeBuildVerifiedAttemptPolicy, purpose: ProjectTextPurpose): ZoeBuildVerifiedAttemptPolicy {
  const {maxCombinedInputTokens, maxOutputTokens, maxBillableOutputTokens, evidence} = policy;
  if (!policy.pricingCatalog.some(price=>price.provider===evidence.provider &&
        price.model===evidence.model && price.id===policy.pricingVersionId) ||
      (evidence.provider !== "openai" && evidence.provider !== "deepseek") ||
      (evidence.provider === "deepseek" && (evidence.providerEnforcedInputLimit !== maxCombinedInputTokens ||
       maxCombinedInputTokens > projectTextBounds(purpose).maxCombinedInputTokens)) ||
      !Number.isSafeInteger(maxCombinedInputTokens) || maxCombinedInputTokens < 1 || maxCombinedInputTokens > AGENT.maxCombinedInputTokens ||
      !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > AGENT.maxOutputTokens ||
      maxBillableOutputTokens !== maxOutputTokens) {
    throw new Error("AI_PROJECT_TEXT_POLICY_OUT_OF_SCOPE");
  }
  const bounds = projectTextBounds(purpose);
  const output = Math.min(maxOutputTokens, bounds.maxOutputTokens);
  return Object.freeze({...policy, maxCombinedInputTokens: Math.min(maxCombinedInputTokens, bounds.maxCombinedInputTokens),
    maxOutputTokens: output, maxBillableOutputTokens: output});
}
