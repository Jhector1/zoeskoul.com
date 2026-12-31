import {providerNanoUsdToCreditUnits, ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET} from "@zoeskoul/platform-server/ai-credits/math";

/** Published standard rates, not an operational approval, reservation ceiling,
 * or evidence that a provider request was charged. Keep these candidates out
 * of the reviewed dispatch registry until provider usage and bounds are verified.
 * USD / million tokens converted exactly to nanodollars / token. */
export const PUBLISHED_MEDIA_RATE_EVIDENCE = Object.freeze({
  image: Object.freeze({model:"gpt-image-2.5-flare-2026-09-08", observedOn:"2026-12-01",
    source:"https://developers.openai.com/api/docs/models/gpt-image-2.5-flare",
    textInputNano:5000n, cachedTextInputNano:1250n, imageInputNano:8000n,
    cachedImageInputNano:2000n, imageOutputNano:30000n}),
  video: Object.freeze({model:"gemini-omni-1.2-flash", observedOn:"2026-12-01",
    source:"https://aistudio.google.com/docs/pricing#gemini-omni-1.2-flash",
    inputNano:1500n, textOutputNano:9000n, videoOutputNano:12000n,
    outputTokensPerSecond:Object.freeze({"360p":1931,"720p":5792})}),
});

/** Normalized, disjoint counters. Missing cached/uncached or output modality
 * data must not be silently treated as zero. These are review calculations,
 * not a browser DTO or a provider receipt parser. */
export type MediaReviewUsage = Readonly<{
  kind:"image"; model:string; textInput:number; cachedTextInput:number;
  imageInput:number; cachedImageInput:number; imageOutput:number;
}> | Readonly<{
  kind:"video"; model:string; input:number; textOutputIncludingThinking:number; videoOutput:number;
}>;
const tokens=(value:unknown):bigint=>{
  if(typeof value!=="number" || !Number.isSafeInteger(value) || value<0)throw Error("MEDIA_REVIEW_USAGE_INVALID");
  return BigInt(value);
};
function result(cost:bigint){
  return Object.freeze({costUsdNano:cost.toString(),creditUnits:providerNanoUsdToCreditUnits(
    cost.toString(),ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion).toString()});
}
export function calculatePublishedMediaUsageCandidate(usage:MediaReviewUsage){
  if(usage.kind==="image"){
    const r=PUBLISHED_MEDIA_RATE_EVIDENCE.image;
    if(usage.model!==r.model)throw Error("MEDIA_REVIEW_MODEL_MISMATCH");
    const output=tokens(usage.imageOutput);
    if(output===0n)throw Error("MEDIA_REVIEW_USAGE_INVALID");
    return result(tokens(usage.textInput)*r.textInputNano+tokens(usage.cachedTextInput)*r.cachedTextInputNano+
      tokens(usage.imageInput)*r.imageInputNano+tokens(usage.cachedImageInput)*r.cachedImageInputNano+output*r.imageOutputNano);
  }
  if(usage.kind!=="video")throw Error("MEDIA_REVIEW_USAGE_INVALID");
  const r=PUBLISHED_MEDIA_RATE_EVIDENCE.video;
  if(usage.model!==r.model)throw Error("MEDIA_REVIEW_MODEL_MISMATCH");
  const output=tokens(usage.videoOutput);
  if(output===0n)throw Error("MEDIA_REVIEW_USAGE_INVALID");
  return result(tokens(usage.input)*r.inputNano+tokens(usage.textOutputIncludingThinking)*r.textOutputNano+output*r.videoOutputNano);
}
/** Published output-only illustration, never an all-inclusive quote. */
export function estimatePublishedVideoOutputCandidate(resolution:"360p"|"720p",seconds:5|10){
  if((resolution!=="360p"&&resolution!=="720p")||(seconds!==5&&seconds!==10))throw Error("MEDIA_REVIEW_SHAPE_INVALID");
  const r=PUBLISHED_MEDIA_RATE_EVIDENCE.video;
  return result(BigInt(r.outputTokensPerSecond[resolution])*BigInt(seconds)*r.videoOutputNano);
}
