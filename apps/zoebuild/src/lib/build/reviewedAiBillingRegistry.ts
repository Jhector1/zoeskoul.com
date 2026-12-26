import {requireVerification} from "./billingVerification";
import { assertZoeCommercialConversion } from "@zoeskoul/platform-server/ai-credits/math";
import type { BuildModelCandidate } from "@zoeskoul/build-routing";
import { readProductionAiBillingRegistry, type ProductionAiBillingRegistry } from "./productionAiBillingRegistry";
import { assertPublishedZoeBuildStandardPrice } from "./publishedModelPriceReviews";
import { assertZoeBuildOperationalBillingReadiness } from "./productionAiBillingReadiness";
import {
  deriveZoeBuildAttemptReservation,
  type ZoeBuildVerifiedAttemptPolicy,
} from "./verifiedAiCreditReservationPolicy";

/**
 * E16C4D3: exact-match, server-owned model billing registry.
 *
 * This does NOT discover or certify model prices. A record becomes eligible only
 * after an operator independently verifies provider terms, model limits, billing
 * categories, processing tier and all hidden-token/tool charges. Never populate
 * from a browser body, AI output or environment-supplied arbitrary JSON.
 *
 * Production reads an operator-controlled immutable pricing snapshot. An absent
 * snapshot refuses all model selections.
 */
export class ZoeBuildBillingRegistryError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ZoeBuildBillingRegistryError";
  }
}

export type ZoeBuildBillingRegistry = Readonly<{
  profiles: readonly ZoeBuildVerifiedAttemptPolicy[];
}>;

/**
 * Use this only inside trusted server-owned billing composition. In production,
 * use resolveProductionZoeBuildBillingProfile (fixed trusted registry path).
 */
export function resolveReviewedZoeBuildBillingProfile(input: Readonly<{
  registry: ZoeBuildBillingRegistry;
  candidate: BuildModelCandidate;
  occurredAt: Date;
}>): ZoeBuildVerifiedAttemptPolicy {
  const { registry, candidate, occurredAt } = input;
  if (!Number.isFinite(occurredAt.getTime())) {
    throw new ZoeBuildBillingRegistryError("AI_BILLING_TIME_INVALID");
  }
  // Fail closed on duplicate keys even if the two entries happen to be identical.
  // A fallback attempt must NEVER silently select a cheaper/incompatible price.
  const matches = registry.profiles.filter(profile =>
    profile.evidence.provider === candidate.provider &&
    profile.evidence.model === candidate.model);
  if (matches.length === 0) {
    throw new ZoeBuildBillingRegistryError("AI_BILLING_MODEL_NOT_REVIEWED");
  }
  if (matches.length !== 1) {
    throw new ZoeBuildBillingRegistryError("AI_BILLING_MODEL_REGISTRY_AMBIGUOUS");
  }
  const selected = matches[0]!;

  // Current rate arithmetic has one price schedule per candidate. GPT-6 Luna
  // and GPT-6.1 Sol have a separate long-context tier over 272K input tokens.
  // Without tier-specific request modeling we disallow those larger inputs.
  if (candidate.provider === "openai" &&
      (candidate.model === "gpt-6-luna" || candidate.model === "gpt-6.1-sol") &&
      selected.maxCombinedInputTokens > 272_000) {
    throw new ZoeBuildBillingRegistryError("AI_BILLING_LONG_CONTEXT_TIER_UNSUPPORTED");
  }

  // D2 validates evidence dates, exact provider/model/price-version match,
  // inclusive input/output billable limits, and the resulting credit ceiling.
  deriveZoeBuildAttemptReservation({ candidate, policy: selected, occurredAt });
  return selected;
}

/** Only this entry point is allowed for production planning route composition. */
export function resolveProductionZoeBuildBillingProfile(
  candidate: BuildModelCandidate,
  occurredAt: Date = new Date(),
): ZoeBuildVerifiedAttemptPolicy {
  const registry=readProductionAiBillingRegistry();
  const profile=validateProductionZoeBuildBillingRegistry(registry,candidate,occurredAt);
  requireVerification(registry.operationalReviews.find(o=>o.provider===candidate.provider&&o.model===candidate.model)!,occurredAt);
  return profile;
}

/** The operator's offline candidate validator shares the exact runtime checks.
 * An explicitly supplied candidate is not a runtime approval or spending grant. */
export function validateProductionZoeBuildBillingRegistry(
  registry: ProductionAiBillingRegistry,
  candidate: BuildModelCandidate,
  occurredAt: Date = new Date(),
): ZoeBuildVerifiedAttemptPolicy {
  const key = candidate.provider + "/" + candidate.model;
  if (registry.changedModels?.includes(key)) throw new ZoeBuildBillingRegistryError("AI_BILLING_TERMS_CHANGED");
  if (registry.invalidModels?.includes(key)) throw new ZoeBuildBillingRegistryError("AI_BILLING_REGISTRY_INVALID");
  const price = registry.profiles.find(p=>p.evidence.provider===candidate.provider && p.evidence.model===candidate.model)?.pricingCatalog[0];
  if (price?.effectiveUntil && occurredAt.getTime() >= Date.parse(price.effectiveUntil))
    throw new ZoeBuildBillingRegistryError("AI_BILLING_PRICE_EXPIRED");
  const policy = resolveReviewedZoeBuildBillingProfile({
    registry: { profiles: registry.profiles },
    candidate,
    occurredAt,
  });
  // Commercial target is owner-approved, but no model/ops sign-off is implied.
  // Production requests must use the exact versioned cross-app conversion.
  assertZoeCommercialConversion(policy.conversion);
  // A D2 attestation does not prove the actual published rate matrix.
  // Independent D6 reviewed-source matching is mandatory for production.
  // Publication dates establish chronology. The verification policy governs freshness.
  assertPublishedZoeBuildStandardPrice({candidate, policy, occurredAt, reviews:registry.priceReviews});
  // D9: model pricing is necessary, NOT sufficient. Funding, credit conversion,
  // provider-account region, edit-route metering and uncertain-charge recovery
  // require their own independent operational approval.
  assertZoeBuildOperationalBillingReadiness({candidate, policy, occurredAt, reviews:registry.operationalReviews});
  return policy;
}
