import {calculatePublishedMediaUsageCandidate,PUBLISHED_MEDIA_RATE_EVIDENCE} from "./publishedMediaRateEvidence";

/** Direct Images API only (not Responses API or streaming partial images).
 * Published direct endpoint pricing has no cache discount. Require both input
 * modalities and reconcile all totals; never derive unknown token counts. */
export function reviewOpenAiImageUsage(model:string,raw:unknown){
  if(model!==PUBLISHED_MEDIA_RATE_EVIDENCE.image.model)throw Error("MEDIA_REVIEW_MODEL_MISMATCH");
  const record=(v:unknown):Record<string,unknown>=>{
    if(!v||typeof v!=="object"||Array.isArray(v))throw Error("MEDIA_REVIEW_USAGE_INCOMPLETE");
    return v as Record<string,unknown>;
  };
  const count=(v:unknown):number=>{
    if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0)throw Error("MEDIA_REVIEW_USAGE_INCOMPLETE");
    return v;
  };
  const u=record(raw),d=record(u.input_tokens_details);
  const input=count(u.input_tokens),output=count(u.output_tokens),total=count(u.total_tokens);
  const text=count(d.text_tokens),image=count(d.image_tokens);
  // Fail closed if the response reports a nonzero cache counter or unknown modality.
  if(Object.keys(d).some(k=>!["text_tokens","image_tokens","cached_tokens"].includes(k)) ||
    (d.cached_tokens!==undefined&&count(d.cached_tokens)!==0)||
    (u.cached_tokens!==undefined&&count(u.cached_tokens)!==0))throw Error("MEDIA_REVIEW_USAGE_UNSUPPORTED");
  if(output===0||BigInt(text)+BigInt(image)!==BigInt(input)||BigInt(input)+BigInt(output)!==BigInt(total))
    throw Error("MEDIA_REVIEW_USAGE_TOTAL_MISMATCH");
  if(u.output_tokens_details!==undefined){
    const od=record(u.output_tokens_details);
    if(Object.keys(od).some(k=>k!=="image_tokens"&&k!=="text_tokens")||count(od.image_tokens)!==output||
      (od.text_tokens!==undefined&&count(od.text_tokens)!==0))throw Error("MEDIA_REVIEW_USAGE_UNSUPPORTED");
  }
  return calculatePublishedMediaUsageCandidate({kind:"image",model,textInput:text,cachedTextInput:0,imageInput:image,cachedImageInput:0,imageOutput:output});
}
