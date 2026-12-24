/** Compact server-observed source transitions, never model-declared progress.
 * This is a bounded pause heuristic, not semantic task completion evidence. */
export const ZOE_DRAFT_TRANSITION="candidate-edit-transition";
type Observation={action:string;arguments:Record<string,unknown>;response:unknown};
const MAX_TRANSITIONS=12;
const hex=/^[a-f0-9]{64}$/;
function transitions(observations:readonly Observation[]){
  const seen=new Set<number>();
  return observations.filter(o=>o.action===ZOE_DRAFT_TRANSITION).flatMap(o=>{
    const {nextStep,before,after}=o.arguments;
    if(typeof nextStep!=="number"||!Number.isSafeInteger(nextStep)||nextStep<1||seen.has(nextStep)||typeof before!=="string"||typeof after!=="string"||!hex.test(before)||!hex.test(after))return [];
    seen.add(nextStep);return [{nextStep,before,after}];
  }).sort((a,b)=>a.nextStep-b.nextStep).slice(-MAX_TRANSITIONS);
}
/** Keep history across slices and ordinary observation compaction, with no source text. */
export function retainZoeDraftTransitions(observations:Observation[]):void {
  const keep=new Set(transitions(observations).map(t=>t.nextStep));
  const seen=new Set<number>();
  for(let i=observations.length-1;i>=0;i--){
    const o=observations[i]!;
    if(o.action!==ZOE_DRAFT_TRANSITION)continue;
    const n=o.arguments.nextStep;
    if(typeof n!=="number"||!keep.has(n)||seen.has(n))observations.splice(i,1);
    else seen.add(n);
  }
}
/** Only called after a settled model action. A pause never promotes source,
 * changes billing, retries a provider call, or spends another build. */
export function recordZoeDraftTransition(observations:Observation[],nextStep:number,before:string,after:string):boolean {
  if(!Number.isSafeInteger(nextStep)||nextStep<1||!hex.test(before)||!hex.test(after))throw Error("INVALID_DRAFT_TRANSITION");
  const prior=transitions(observations);
  if(prior.some(t=>t.nextStep>=nextStep))return false;
  // Keep the original tool result last for the existing repair strategy.
  observations.splice(Math.max(0,observations.length-1),0,{action:ZOE_DRAFT_TRANSITION,arguments:{nextStep,before,after},response:{}});
  retainZoeDraftTransitions(observations);
  const history=[...prior,{nextStep,before,after}].slice(-MAX_TRANSITIONS);
  const tail=history.slice(-3);
  if(tail.length===3&&tail.every(t=>t.before===after&&t.after===after))return true;
  // Exact repeated returns to the same bytes, not a claim of semantic equivalence.
  return before!==after&&history.filter(t=>t.before!==t.after&&t.after===after).length>=3;
}
