import {calculatePublishedMediaUsageCandidate,PUBLISHED_MEDIA_RATE_EVIDENCE} from "./publishedMediaRateEvidence";

/** Review-only interpretation of the documented Interactions API usage fields.
 * Do not infer missing thought/modality counters from output length or totals.
 * No settlement, dispatch approval or pricing registry mutation occurs here. */
export function reviewGeminiVideoUsage(model:string,raw:unknown){
  if(model!==PUBLISHED_MEDIA_RATE_EVIDENCE.video.model)throw Error("MEDIA_REVIEW_MODEL_MISMATCH");
  const record=(value:unknown):Record<string,unknown>=>{
    if(!value||typeof value!=="object"||Array.isArray(value))throw Error("MEDIA_REVIEW_USAGE_INCOMPLETE");
    return value as Record<string,unknown>;
  };
  const count=(value:unknown):number=>{
    if(typeof value!=="number"||!Number.isSafeInteger(value)||value<0)throw Error("MEDIA_REVIEW_USAGE_INCOMPLETE");
    return value;
  };
  const u=record(raw);
  const input=count(u.total_input_tokens), output=count(u.total_output_tokens),thought=count(u.total_thought_tokens),total=count(u.total_tokens);
  if(count(u.total_cached_tokens)!==0||count(u.total_tool_use_tokens)!==0)throw Error("MEDIA_REVIEW_USAGE_UNSUPPORTED");
  if(BigInt(input)+BigInt(output)+BigInt(thought)!==BigInt(total))throw Error("MEDIA_REVIEW_USAGE_TOTAL_MISMATCH");
  const details=u.output_tokens_by_modality;
  if(!Array.isArray(details)||details.length===0||details.length>2)throw Error("MEDIA_REVIEW_USAGE_INCOMPLETE");
  let video=0,text=0;
  const seen=new Set<string>();
  for(const item of details){
    const entry=record(item), modality=entry.modality;
    if(modality!=="video"&&modality!=="text")throw Error("MEDIA_REVIEW_USAGE_UNSUPPORTED");
    if(seen.has(modality))throw Error("MEDIA_REVIEW_USAGE_UNSUPPORTED");
    seen.add(modality);
    if(modality==="video")video=count(entry.tokens);else text=count(entry.tokens);
  }
  if(video===0||BigInt(video)+BigInt(text)!==BigInt(output))throw Error("MEDIA_REVIEW_USAGE_TOTAL_MISMATCH");
  return calculatePublishedMediaUsageCandidate({kind:"video",model,input,textOutputIncludingThinking:text+thought,videoOutput:video});
}
