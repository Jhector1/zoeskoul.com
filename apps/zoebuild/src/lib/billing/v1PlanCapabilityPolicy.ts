import type { BuilderPaidAccess, BuilderV1Feature } from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";

export type V1Capability = "chat" | BuilderV1Feature;
/** The fast model is server-owned, never selected by a prompt or browser.
 * Paid candidate selection remains the responsibility of the existing
 * reviewed billing/model registry, not this policy. */
import {PROJECT_TEXT_CANDIDATE} from "@zoeskoul/ai-core/projectTextPolicyBounds";
export const V1_FREE_FAST_MODEL = Object.freeze({provider:PROJECT_TEXT_CANDIDATE.provider,model:PROJECT_TEXT_CANDIDATE.model} as const);
export function v1FreeModelMatches(candidate:Readonly<{provider:string;model:string}>):boolean {
  return candidate.provider===V1_FREE_FAST_MODEL.provider && candidate.model===V1_FREE_FAST_MODEL.model;
}

// Keep calendar funding and application policy on one shared UTC clock.
export { builderFreeMonthlyWindow as v1FreeMonthlyWindow } from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
