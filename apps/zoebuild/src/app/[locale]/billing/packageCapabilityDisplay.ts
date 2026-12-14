import type { BuilderCapabilityKey, BuilderCapabilityPlan, BuilderCapabilityRevision } from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";

export type PackageCapabilityDisplay = "configured" | "disabled" | "planned" | "unknown";

/** Display the published configuration, not a grant, a payment or provider readiness. */
export function packageCapabilityDisplay(revision: BuilderCapabilityRevision | null, plan: BuilderCapabilityPlan, feature: BuilderCapabilityKey): PackageCapabilityDisplay {
  const global = revision?.configuration?.global?.[feature];
  const local = revision?.configuration?.plans?.[plan]?.[feature];
  if (typeof global !== "boolean" || typeof local !== "boolean") return "unknown";
  if (!global || !local) return "disabled";
  if (feature === "team" || feature === "advanced_deploy" || feature === "custom_domain") return "planned";
  return "configured";
}
