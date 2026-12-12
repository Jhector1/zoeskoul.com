import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {ZOE_AGENT_MAX_NEXT_STEP} from "./zoeAgentStepBudget";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
/** Explicit owner acknowledgement, not a provider financial resolution. */
export type StandaloneProviderRecovery=Readonly<{nextStep:number;draftSha256:string;acknowledgeUnresolvedHold:true}>;
export function parseStandaloneProviderRecovery(value:unknown):StandaloneProviderRecovery|null{
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==3)return null;
 const v=value as Partial<StandaloneProviderRecovery>;
 if(typeof v.nextStep!=="number"||!Number.isSafeInteger(v.nextStep)||v.nextStep<1||v.nextStep>=ZOE_AGENT_MAX_NEXT_STEP||typeof v.draftSha256!=="string"||!(/^[a-f0-9]{64}$/).test(v.draftSha256)||v.acknowledgeUnresolvedHold!==true)return null;
 return {nextStep:v.nextStep,draftSha256:v.draftSha256,acknowledgeUnresolvedHold:true};
}
export function prepareStandaloneProviderRecovery(state:ZoeAgentCheckpointState,consent:StandaloneProviderRecovery):ZoeAgentCheckpointState|null{
 if(!parseStandaloneProviderRecovery(consent)||(state.sourceScope!==undefined&&state.sourceScope!=="standalone-draft")||state.phase!=="working"||state.nextStep!==consent.nextStep||!state.stagedEdits.length||state.standaloneDependencyPreparation||state.pendingImage||state.verifiedCandidate||state.proposalSummary!==undefined||["standalone-draft-prepared","shopify_content_approval"].includes(state.observations.at(-1)?.action??"")||candidateCommitRequestDigest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)))!==consent.draftSha256)return null;
 // This ordinal was dispatched but its result was NOT received or applied.
 // Keep all edits, inspection coverage and observations. Do not invent output.
 return {...state,nextStep:state.nextStep+1,observations:[...state.observations,{action:"provider-outcome-unresolved",arguments:{stepIndex:state.nextStep},response:{reason:"AI_METERING_PROVIDER_OUTCOME_UNKNOWN",instruction:"The prior provider request was interrupted; no output from it was applied. The owner explicitly authorized a separate future continuation. Preserve all retained staged files and inspection progress. Continue the original implementation from the retained source. Do not claim the interrupted action succeeded.",stagedFileCount:state.stagedEdits.length}}]};
}
