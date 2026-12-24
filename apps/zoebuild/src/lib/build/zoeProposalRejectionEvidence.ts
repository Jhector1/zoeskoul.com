/** Closed presentation categories for retained proposal failures. Do not emit
 * raw model output, source paths, snippets or arbitrary exception strings. */
const categories = ["source-inspection","protected-source","patch-application","candidate-validation","syntax","compiler","runtime","browser","proposal"] as const;
export type ZoeProposalRejectionCategory = typeof categories[number];
export function readZoeProposalRejectionCategory(value:unknown):ZoeProposalRejectionCategory|undefined {
  return categories.find(category=>category===value);
}
export function classifyZoeProposalRejection(observation:{action:string;response:unknown}):ZoeProposalRejectionCategory {
  switch(observation.action){
    case "candidate-syntax-rejected":return "syntax";
    case "candidate-build-rejected":case "candidate-build-investigation":return "compiler";
    case "candidate-runtime-rejected":return "runtime";
    case "candidate-browser-rejected":return "browser";
    case "candidate-source-investigation":return "candidate-validation";
  }
  const response=observation.response&&typeof observation.response==="object"?observation.response as {reason?:unknown;rejected?:unknown}:{};
  const rejected=Array.isArray(response.rejected)?response.rejected.map(item=>item&&typeof item==="object"?item.code:undefined):[];
  const reasons=[response.reason,...rejected];
  if(reasons.includes("PROTECTED_DRAFT_PATH"))return "protected-source";
  if(reasons.includes("EXISTING_SOURCE_NOT_FULLY_READ"))return "source-inspection";
  if(["EMPTY_PATCHES","PATCH_SELECTOR_INVALID","PATCH_SELECTOR_MIXED","PATCH_SOURCE_STALE","PATCH_RANGE_MISMATCH","PATCH_RANGE_OVERLAP","PATCH_ANCHOR_MISSING","PATCH_ANCHOR_AMBIGUOUS"].some(code=>reasons.includes(code)))return "patch-application";
  return response.reason==="CANDIDATE_VALIDATION_FAILED"?"candidate-validation":"proposal";
}
export function zoeEquivalentProposalPauseMessage(category:ZoeProposalRejectionCategory|undefined,files:number,images:number):string {
  const explanation:Record<ZoeProposalRejectionCategory,string>={
    "source-inspection":"The proposed changes repeatedly targeted source that had not been fully inspected.",
    "protected-source":"The proposed changes repeatedly targeted source outside the admitted edit scope.",
    "patch-application":"The proposed source patches repeatedly failed to match the current draft.",
    "candidate-validation":"The proposed changes repeatedly failed source or candidate validation.",
    syntax:"The proposed changes repeatedly failed source syntax checks.",
    compiler:"The proposed changes repeatedly failed isolated compilation.",
    runtime:"The proposed changes repeatedly failed isolated runtime checks.",
    browser:"The proposed changes repeatedly failed isolated browser checks.",
    proposal:"The proposed changes repeatedly failed proposal validation.",
  };
  const reason=category?explanation[category]:"Repeated proposals encountered equivalent rejection evidence.";
  const retained=files>0?`${files} draft file(s) are preserved.`:"No edited files are staged in this draft.";
  return `${reason} Further automatic AI requests stopped. ${retained}${images>0?` ${images} completed image(s) are preserved.`:""} The verified revision is unchanged. Review the retained failure before requesting more work.`;
}
