import {resolveReviewedMediaQuote} from "./reviewedMediaPricing";
import {IMAGE_BUDGET_MODEL,VIDEO_BUDGET_MODEL} from "./mediaGenerationBudget";
import type {MediaPricingShape} from "./reviewedMediaPricing";

/** Presentation only. Admission always recomputes the exact request's quote
 * under the existing funding and ownership gates. Never accept this guide as
 * payment authority or as a guarantee of final cost or provider availability. */
export function mediaCreditReservationGuide(at:Date=new Date()) {
  const pair=(shape:MediaPricingShape)=>({
    newUnits:resolveReviewedMediaQuote({...shape,hasReference:false},at).maximumUnits,
    referenceUnits:resolveReviewedMediaQuote({...shape,hasReference:true},at).maximumUnits,
  });
  try {
    const images=(["low","medium","high"] as const).map(quality=>({quality,...pair({kind:"image",provider:"openai",model:IMAGE_BUDGET_MODEL,aspectRatio:"1:1",background:"opaque",quality,hasReference:false})}));
    const videos=([5,10] as const).flatMap(durationSeconds=>(["360p","720p"] as const).map(resolution=>({durationSeconds,resolution,...pair({kind:"video",provider:"gemini",model:VIDEO_BUDGET_MODEL,aspectRatio:"16:9",durationSeconds,resolution,hasReference:false})})));
    return {kind:"reservation-guide" as const,images,videos};
  } catch { return null; }
}
