import {isBuilderV1LocalTestDatabase} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
import type {BuildModelCandidate} from "@zoeskoul/build-routing";
import type {AiPricingVersion} from "@zoeskoul/ai-json";
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET} from "@zoeskoul/platform-server/ai-credits/math";
import {ZOEBUILD_PUBLISHED_STANDARD_PRICE_REVIEWS,assertPublishedZoeBuildStandardPrice} from "./publishedModelPriceReviews";
import {deriveZoeBuildAttemptReservation,type ZoeBuildVerifiedAttemptPolicy} from "./verifiedAiCreditReservationPolicy";
import {PROJECT_TEXT_CANDIDATE,projectTextBounds,type ProjectTextPurpose} from "./projectTextPolicyBounds";
import {ZoeBuildPaidEditSelectionError} from "./selectionError";
type Env=Readonly<Record<string,string|undefined>>;
export const LOCAL_PROJECT_TEXT_CANDIDATE=PROJECT_TEXT_CANDIDATE;
/** Owner-approved local-only renewal, after rechecking the official Standard/global
 * Luna and Sol model pages on 2026-12-30. The historical compiled rate snapshot
 * is not rewritten; only Luna is authorized by this local text lane. No rolling
 * renewal, retroactive approval, environment override or production grant. */
export const LOCAL_PROJECT_TEXT_APPROVAL=Object.freeze({
  pricingVersionId:"v1-local-project-text-20261230",
  reviewedSnapshotAt:"2026-12-07T02:03:00Z",
  effectiveFrom:"2026-12-30T09:50:22.000Z",
  effectiveUntil:"2027-01-29T09:50:22.000Z",
});
export const deny=(code:string):never=>{throw new ZoeBuildPaidEditSelectionError(code);};
/** Local metered model availability only; funding is proven independently on
 * each request. No production model or cost approval is implied. */
// The ordinary local editor is always metered. Payment test switches control
// checkout, not access to already verified funding. Paid local text still
// requires a test Stripe key; live commercial approval remains separate.
export function paidTextEnabled(env:Env){return Boolean(env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_"));}
export function localProjectTextScope(userId:string,env:Env=process.env,platform:string=process.platform):"test"|null{
  if(platform!=="darwin"||env.NODE_ENV!=="development"||!userId.trim()||!isBuilderV1LocalTestDatabase(env))return null;
  // Never allow a live key to use this development pricing lane.
  if(env.LEARNOIR_STRIPE_SECRET_KEY&&!env.LEARNOIR_STRIPE_SECRET_KEY.startsWith("sk_test_"))return null;
  return "test";
}
/** The existing source rate review, exact global Responses transport, input
 * counting and output cap bound this LOCAL text-only test. This is not an
 * operational production attestation, and never populates either registry. */
export function deriveLocalProjectTextPolicy(candidate:BuildModelCandidate,at:Date,purpose:ProjectTextPurpose="short_text"):ZoeBuildVerifiedAttemptPolicy{
  if(candidate.provider!==LOCAL_PROJECT_TEXT_CANDIDATE.provider||candidate.model!==LOCAL_PROJECT_TEXT_CANDIDATE.model)return deny("AI_LOCAL_TEXT_MODEL_REFUSED");
  const reviews=ZOEBUILD_PUBLISHED_STANDARD_PRICE_REVIEWS.filter(r=>r.provider===candidate.provider&&r.model===candidate.model);
  if(reviews.length!==1)return deny("AI_LOCAL_TEXT_PRICE_REQUIRED");
  const snapshot=reviews[0]!;
  const approval=LOCAL_PROJECT_TEXT_APPROVAL;
  if(snapshot.observedAt!==approval.reviewedSnapshotAt)return deny("AI_LOCAL_TEXT_PRICE_REQUIRED");
  // Re-observation of the unchanged source rate matrix, not a production review.
  const review={...snapshot,initialObservedAt:snapshot.initialObservedAt??snapshot.observedAt,observedAt:approval.effectiveFrom};
  const price:AiPricingVersion={id:approval.pricingVersionId,provider:"openai",model:candidate.model,currency:"USD",effectiveFrom:approval.effectiveFrom,effectiveUntil:approval.effectiveUntil,rates:Object.entries(review.rates).map(([category,usdPerMillionTokens])=>({category:category as AiPricingVersion["rates"][number]["category"],usdPerMillionTokens}))};
  // Keep short text at its original cap. Agent steps can emit whole files and
  // need the existing transport's larger bounded output allowance. This is
  // server-selected, local-only, and priced before any provider dispatch.
  const bounds=projectTextBounds(purpose);
  const outputLimit=Math.min(bounds.maxOutputTokens,review.maximumModelOutputTokens);
  // The existing reviewed Standard input-price boundary is the actual
  // agent context ceiling; do not impose the short-text pilot's 20k cap.
  // Count the exact request before reserve/dispatch. The existing reservation
  // derivation prices this whole worst-case bound and settles actual usage.
  const inputLimit=Math.min(bounds.maxCombinedInputTokens,review.longContextStartsAboveInputTokens);
  const policy:ZoeBuildVerifiedAttemptPolicy={pricingCatalog:[price],pricingVersionId:price.id,conversion:ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion,maxCombinedInputTokens:inputLimit,maxOutputTokens:outputLimit,maxBillableOutputTokens:outputLimit,evidence:{sourceUrl:review.sourceUrl,verifiedAt:review.observedAt,verifierId:"v1-local-project-text-source-rate-review",provider:"openai",model:candidate.model,pricingVersionId:price.id,inputLimitCoversAllBilledInput:true,outputLimitCoversReasoningTokens:true,noOtherBillableFeatures:true}};
  assertPublishedZoeBuildStandardPrice({candidate,policy,occurredAt:at,reviews:[review]});
  deriveZoeBuildAttemptReservation({candidate,policy,occurredAt:at});
  return policy;
}
