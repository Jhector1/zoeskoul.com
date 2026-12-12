import type { BuilderPaidAccess, BuilderV1Feature } from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";

export type V1Capability = "chat" | BuilderV1Feature;
export type V1PlanPolicy = Readonly<{
  plan: "free" | BuilderPaidAccess["packageKey"] | "unavailable";
  capabilities: readonly V1Capability[];
  modelPolicy: "fast_only" | "reviewed_paid" | "none";
}>;

/** A missing or invalid paid proof is NOT evidence of Free eligibility.
 * The Free branch is only a policy projection; it neither grants credits nor
 * authorizes a provider request. Future authenticated Free admission must
 * verify account eligibility, monthly funding and required metering first. */
export function projectV1PlanPolicy(input:
  | Readonly<{kind:"eligible_free"}>
  | Readonly<{kind:"paid"; access:BuilderPaidAccess|null}>
  | Readonly<{kind:"unavailable"}>,
): V1PlanPolicy {
  if (input.kind === "eligible_free")
    return {plan:"free",capabilities:["chat"],modelPolicy:"fast_only"};
  if (input.kind === "paid" && input.access)
    return {plan:input.access.packageKey,capabilities:["chat",...input.access.features],modelPolicy:"reviewed_paid"};
  return {plan:"unavailable",capabilities:[],modelPolicy:"none"};
}

export function v1PlanCapabilityAllowed(policy:V1PlanPolicy, capability:V1Capability):boolean {
  return policy.capabilities.includes(capability);
}

/** The fast model is server-owned, never selected by a prompt or browser.
 * Paid candidate selection remains the responsibility of the existing
 * reviewed billing/model registry, not this policy. */
export const V1_FREE_FAST_MODEL = Object.freeze({provider:"openai",model:"gpt-6-luna"} as const);
export function v1FreeModelMatches(candidate:Readonly<{provider:string;model:string}>):boolean {
  return candidate.provider===V1_FREE_FAST_MODEL.provider && candidate.model===V1_FREE_FAST_MODEL.model;
}

// Keep calendar funding and application policy on one shared UTC clock.
export { builderFreeMonthlyWindow as v1FreeMonthlyWindow } from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
