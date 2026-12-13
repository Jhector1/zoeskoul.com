import {createHash} from "node:crypto";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {createStandaloneRenderSmokePlan,readStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
export function verificationRetryDraftDigest(state:ZoeAgentCheckpointState){return createHash("sha256").update(JSON.stringify([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)))).digest("hex");}
export function canRetryVerificationOnly(state:ZoeAgentCheckpointState){
 if(state.pendingImage||!state.stagedEdits.length||state.observations.at(-1)?.action==="shopify_content_approval")return false;
 if(state.sourceScope===undefined)return state.phase==="verification-pending";
 // Only the exact completed server-owned smoke plan, not a working/repair draft.
 try{return state.sourceScope==="standalone-draft"&&state.phase==="working"&&readStandaloneDraftVerificationPlan(state)?.format===2;}catch{return false;}
}
export function verificationRetryCheckpointCurrent(state:ZoeAgentCheckpointState,digest:unknown){return (canRetryVerificationOnly(state)||state.phase==="proposal-ready"&&state.sourceScope===undefined&&!state.pendingImage&&state.stagedEdits.length>0&&state.observations.at(-1)?.action!=="shopify_content_approval")&&typeof digest==="string"&&verificationRetryDraftDigest(state)===digest;}
/** Pure candidate conversion; the checkpoint store owns all authorization and
 * CAS. This does not attest compilation or grant any tool/AI execution. */
export function prepareStandaloneVerificationRecovery(previous:ZoeAgentCheckpointState):ZoeAgentCheckpointState|null{
 if(previous.sourceScope!==undefined||!canRetryVerificationOnly(previous)||previous.phase!=="verification-pending"||previous.verificationPurpose!==undefined||
    !Number.isSafeInteger(previous.nextStep)||previous.nextStep<1||typeof previous.proposalSummary!=="string"||
    previous.shopifyDiscoveryBinding||previous.shopifyApproval||previous.shopifyMediaApproval||previous.functionalVerification||previous.browserChecks||previous.browserPlanCorrections||previous.verifiedCandidate||
    previous.observations.some(o=>o.action.startsWith("media_")||o.action.startsWith("media-")||o.action.startsWith("shopify_")||o.action==="existing-media-capability-upgraded"))return null;
 const {proposalSummary,verificationInterruption,verificationPause,verificationPurpose,mediaReuse,mediaGeneration,mediaOptimization,...rest}=previous;
 return {...rest,sourceScope:"standalone-draft",standaloneFunctionalTesting:false,phase:"working",observations:[...previous.observations,
  {action:"standalone-verification-recovered",arguments:{draftSha256:verificationRetryDraftDigest(previous)},response:{previousPhase:previous.phase,verificationInterruption:verificationInterruption??null,verificationPause:verificationPause??null,previousMediaReuse:mediaReuse??false,previousMediaGeneration:mediaGeneration??false,previousMediaOptimization:mediaOptimization??false,previousVerificationPurpose:verificationPurpose??"final"}},
  {action:"standalone-draft-prepared",arguments:{draftSha256:verificationRetryDraftDigest(previous)},response:{state:"unverified-draft",summary:proposalSummary,stagedFileCount:previous.stagedEdits.length,verificationPlan:createStandaloneRenderSmokePlan()}}]};
}
