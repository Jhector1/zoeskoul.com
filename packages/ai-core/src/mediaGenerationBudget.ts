import {ZOE_OPENAI_IMAGE_MODEL,ZOE_GEMINI_VIDEO_MODEL} from "./mediaModels";
import {providerNanoUsdToCreditUnits,ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET} from "@zoeskoul/platform-server/ai-credits/math";
import type {MediaPricingShape} from "./reviewedMediaPricing";

/** Immutable product reservation budget, NOT a provider price ceiling. Actual
 * settlement continues to use the pinned provider token rates and original
 * usage receipt. Over-budget results retain their hold for reconciliation.
 * Version this schedule rather than mutating historical reservations. */
export const IMAGE_BUDGET_MODEL=ZOE_OPENAI_IMAGE_MODEL;
export const IMAGE_BUDGET_START="2026-12-10T00:00:00.000Z";
export const IMAGE_BUDGET_PREFIX="zoe-image-reservation-v1:";
export function imageGenerationBudget(shape:MediaPricingShape,at:Date){
  if(shape.kind!=="image" || shape.provider!=="openai" || shape.model!==IMAGE_BUDGET_MODEL ||
    !Number.isFinite(at.getTime()) || at.getTime()<Date.parse(IMAGE_BUDGET_START) ||
    !["1:1","3:2","2:3"].includes(shape.aspectRatio) || !["opaque","transparent"].includes(shape.background) ||
    typeof shape.hasReference!=="boolean" || !["low","medium","high"].includes(shape.quality))return null;
  // Reservation budgets are deliberately separate from measured usage. 1 credit
  // = $0.005 of provider usage under the existing two-times markup conversion.
  const base={low:100_000_000n,medium:200_000_000n,high:500_000_000n}[shape.quality];
  const maximumCostUsdNano=(base+(shape.hasReference?100_000_000n:0n)).toString();
  const conversion=ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion;
  const pricingVersionId=IMAGE_BUDGET_PREFIX+`${shape.aspectRatio}:${shape.quality}:${shape.background}:${shape.hasReference?"edit":"new"}`;
  return Object.freeze({pricingVersionId,maximumCostUsdNano,maximumUnits:providerNanoUsdToCreditUnits(maximumCostUsdNano,conversion).toString(),conversion});
}

/** Versioned video reservation, not a guaranteed maximum provider cost.
 * 25% output margin plus $0.05 for other metered usage, plus $0.05 for a reference.
 * Settlement retains the existing measured usage and over-budget reconciliation. */
export const VIDEO_BUDGET_MODEL=ZOE_GEMINI_VIDEO_MODEL;
export const VIDEO_BUDGET_PREFIX="zoe-video-reservation-v1:";
export function videoGenerationBudget(shape:MediaPricingShape,at:Date){
  if(shape.kind!=="video"||shape.provider!=="gemini"||shape.model!==VIDEO_BUDGET_MODEL||
    !Number.isFinite(at.getTime())||at.getTime()<Date.parse(IMAGE_BUDGET_START)||
    !["16:9","9:16"].includes(shape.aspectRatio)||![5,10].includes(shape.durationSeconds)||
    !["360p","720p"].includes(shape.resolution)||typeof shape.hasReference!=="boolean")return null;
  const output=BigInt(shape.durationSeconds)*BigInt({"360p":1931,"720p":5792}[shape.resolution])*12000n;
  const maximumCostUsdNano=(output*5n/4n+50_000_000n+(shape.hasReference?50_000_000n:0n)).toString();
  const conversion=ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion;
  const pricingVersionId=VIDEO_BUDGET_PREFIX+`${shape.aspectRatio}:${shape.durationSeconds}:${shape.resolution}:${shape.hasReference?"reference":"new"}`;
  return Object.freeze({pricingVersionId,maximumCostUsdNano,maximumUnits:providerNanoUsdToCreditUnits(maximumCostUsdNano,conversion).toString(),conversion});
}
