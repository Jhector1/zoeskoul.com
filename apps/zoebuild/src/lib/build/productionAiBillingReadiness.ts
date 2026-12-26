import type { BuildModelCandidate } from "@zoeskoul/build-routing";
import type { ZoeBuildVerifiedAttemptPolicy } from "./verifiedAiCreditReservationPolicy";

/** Operational approval is bound to exact financial terms and trusted evidence. */
export type ZoeBuildOperationalBillingReview = Readonly<{
  provider: "openai" | "deepseek";
  model: string;
  pricingVersionId: string;
  conversionVersionId: string;
  reviewedAt: string;
  reviewerId: string;
  processingTier: "default";
  processingEndpoint: "https://api.openai.com/v1" | "https://api.deepseek.com";
  regionScope: "global";
  evidenceRefs: Readonly<{
    /** Account/project configuration & billable region confirmation. */
    providerAccountRegion: string;
    /** Credit-unit conversion, markup, and economic loss bounds. */
    creditConversionEconomics: string;
    /** Verified paid-event credit issuance, deduplication, refunds & chargebacks. */
    verifiedFundingAndReversals: string;
    /** Durable reconciliation of unknown/failed provider outcomes and holds. */
    uncertainChargeReconciliation: string;
    /** Authenticated generation AND targeted-edit routes use this same meter. */
    generationAndEditRouteEnforcement: string;
    /** Alerts, aged holds, investigations, dispute process & audit retention. */
    billingOperationsAndAudit: string;
  }>;
}>;

export class ZoeBuildOperationalReadinessError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ZoeBuildOperationalReadinessError";
  }
}

/** No production approvals. Must NEVER populate from env, browser, or AI output. */
export const ZOEBUILD_APPROVED_BILLING_OPERATIONS: readonly ZoeBuildOperationalBillingReview[] =
  Object.freeze([]);


const EVIDENCE_FIELDS = [
  "providerAccountRegion",
  "creditConversionEconomics",
  "verifiedFundingAndReversals",
  "uncertainChargeReconciliation",
  "generationAndEditRouteEnforcement",
  "billingOperationsAndAudit",
] as const;
// These are identifiers of external reviewed documents/CI proofs, not secrets.
const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{7,199}$/;

/** Production supplies the reviews from the root-controlled publication. */
export function assertZoeBuildOperationalBillingReadiness(input: Readonly<{
  candidate: BuildModelCandidate;
  policy: ZoeBuildVerifiedAttemptPolicy;
  occurredAt: Date;
  reviews?: readonly ZoeBuildOperationalBillingReview[];
}>): ZoeBuildOperationalBillingReview {
  const { candidate, policy, occurredAt } = input;
  if (!Number.isFinite(occurredAt.getTime())) {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_TIME_INVALID");
  }
  if (candidate.provider !== "openai" && candidate.provider !== "deepseek") {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_PROVIDER_UNSUPPORTED");
  }
  const matches = (input.reviews ?? ZOEBUILD_APPROVED_BILLING_OPERATIONS)
    .filter(review => review.provider === candidate.provider && review.model === candidate.model);
  if (matches.length !== 1) {
    throw new ZoeBuildOperationalReadinessError(matches.length === 0
      ? "AI_BILLING_OPERATIONS_NOT_APPROVED" : "AI_BILLING_OPERATIONS_AMBIGUOUS");
  }
  const review = matches[0]!;
  if (review.pricingVersionId !== policy.pricingVersionId ||
      review.conversionVersionId !== policy.conversion.versionId ||
      review.processingTier !== "default" ||
      review.processingEndpoint !== (candidate.provider === "deepseek" ? "https://api.deepseek.com" : "https://api.openai.com/v1") ||
      review.regionScope !== "global") {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_SCOPE_MISMATCH");
  }
  const reviewedAt = Date.parse(review.reviewedAt);
  const ageMs = occurredAt.getTime() - reviewedAt;
  if (!Number.isFinite(reviewedAt) || ageMs < 0) {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_REVIEW_INVALID");
  }
  if (typeof review.reviewerId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{2,159}$/.test(review.reviewerId)) {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_REVIEWER_INVALID");
  }
  if (!review.evidenceRefs || typeof review.evidenceRefs !== "object") {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_EVIDENCE_INCOMPLETE");
  }
  const evidence = EVIDENCE_FIELDS.map(field => review.evidenceRefs[field]);
  if (evidence.some(ref => typeof ref !== "string" || !REF_PATTERN.test(ref)) ||
      new Set(evidence).size !== EVIDENCE_FIELDS.length) {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_EVIDENCE_INCOMPLETE");
  }
  return review;
}
