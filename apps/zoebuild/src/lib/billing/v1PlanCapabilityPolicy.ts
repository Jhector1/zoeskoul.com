import type { BuilderPaidAccess, BuilderV1Feature } from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";

export type V1Capability = "chat" | BuilderV1Feature;
/** The fast model is server-owned, never selected by a prompt or browser.
 * Paid candidate selection remains the responsibility of the existing
 * reviewed billing/model registry, not this policy. */
export const V1_FREE_FAST_MODEL = Object.freeze({provider:"openai",model:"gpt-6-luna"} as const);
export function v1FreeModelMatches(candidate:Readonly<{provider:string;model:string}>):boolean {
  return candidate.provider===V1_FREE_FAST_MODEL.provider && candidate.model===V1_FREE_FAST_MODEL.model;
}

// Keep calendar funding and application policy on one shared UTC clock.
export { builderFreeMonthlyWindow as v1FreeMonthlyWindow } from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
