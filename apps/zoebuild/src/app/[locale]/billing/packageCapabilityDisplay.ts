import type { BuilderCapabilityKey, BuilderCapabilityPlan, BuilderCapabilityRevision } from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";

export type PackageCapabilityDisplay = "configured" | "disabled" | "planned" | "unknown";

/** Both plan membership and launch status come from the same published DB
 * revision. No feature-specific client switches; operational gates are separate. */
export function packageCapabilityDisplay(revision: BuilderCapabilityRevision | null, plan: BuilderCapabilityPlan, feature: BuilderCapabilityKey): PackageCapabilityDisplay {
  const global = revision?.configuration?.global?.[feature];
  const local = revision?.configuration?.plans?.[plan]?.[feature];
  if (typeof global !== "boolean" || typeof local !== "boolean") return "unknown";
  if (!global || !local) return "disabled";
  if(feature==="remove_branding")return "configured";
  const availability=revision?.configuration.availability?.[feature];
  return availability==="planned"?"planned":availability==="available"?"configured":"unknown";
}
