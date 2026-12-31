import type { BuildModelCandidate } from "@zoeskoul/build-routing";
import type { ZoeBuildVerifiedAttemptPolicy } from "./verifiedAiCreditReservationPolicy";

/** The legacy operational record carries binding transport and conversion scope. */
export type ZoeBuildOperationalBillingReview = Readonly<{
  provider: "openai" | "deepseek";
  model: string;
  pricingVersionId: string;
  conversionVersionId: string;
  reviewedAt: string;
  reviewerId: string;
  /** Historical V16d.3f incident identity only. No verifier or schedule is required. */
  verification?: {approvalSha256:string;outcome:string};
  processingTier: "default";
  processingEndpoint: "https://api.openai.com/v1" | "https://api.deepseek.com";
  regionScope: "global";
  evidenceRefs?: Readonly<Record<string,unknown>>;
}>;

export class ZoeBuildOperationalReadinessError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ZoeBuildOperationalReadinessError";
  }
}

/** Empty compatibility export for historical source audits. No runtime lookup. */
export const ZOEBUILD_APPROVED_BILLING_OPERATIONS: readonly ZoeBuildOperationalBillingReview[] =
  Object.freeze([]);


/** Production supplies the reviews from the root-controlled publication. */
export function assertZoeBuildOperationalBillingReadiness(input: Readonly<{
  candidate: BuildModelCandidate;
  policy: ZoeBuildVerifiedAttemptPolicy;
  occurredAt: Date;
  reviews: readonly ZoeBuildOperationalBillingReview[];
}>): ZoeBuildOperationalBillingReview {
  const { candidate, policy, occurredAt } = input;
  if (!Number.isFinite(occurredAt.getTime())) {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_TIME_INVALID");
  }
  if (candidate.provider !== "openai" && candidate.provider !== "deepseek") {
    throw new ZoeBuildOperationalReadinessError("AI_BILLING_OPERATIONS_PROVIDER_UNSUPPORTED");
  }
  const matches = input.reviews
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
  // Only the approved scope matters at dispatch. Historical audit files
  // and review dates have no role in spending authorization.
  return review;
}
