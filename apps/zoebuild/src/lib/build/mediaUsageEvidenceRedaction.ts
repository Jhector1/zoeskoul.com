/** Evidence discovery only, not a billing parser. Allow bounded counters and
 * known modality labels through; never log prompts, IDs, URLs or arbitrary text. */
export function redactMediaUsageEvidence(raw:unknown):unknown {
  let remaining=128;
  function visit(value:unknown,depth:number):unknown {
    if(--remaining<0||depth>6)return "[omitted]";
    if(value===null||value===undefined)return null;
    if(typeof value==="number")return Number.isSafeInteger(value)&&value>=0?value:"[omitted]";
    if(typeof value==="string")return /^(TEXT|IMAGE|VIDEO|AUDIO|DOCUMENT|THINKING|REASONING|text|image|video|audio|document|thinking|reasoning)$/.test(value)?value:"[omitted]";
    if(Array.isArray(value))return value.slice(0,16).map(v=>visit(v,depth+1));
    if(typeof value!=="object")return "[omitted]";
    return Object.fromEntries(Object.entries(value).slice(0,64).filter(([key])=>
      /^(?:(?:total_|cached_|input_|output_|thought_|thoughts_|thinking_|reasoning_|text_|image_|audio_|video_|tool_use_|prompt_|candidates_)*(?:tokens?|token_count|token_details|tokens_details|tokens_by_modality|count|modality|duration_seconds)|(?:total|cached|input|output|thoughts|thinking|reasoning|text|image|audio|video|details|usage))$/.test(key)
    ).map(([key,v])=>[key,visit(v,depth+1)]));
  }
  return visit(raw,0);
}
