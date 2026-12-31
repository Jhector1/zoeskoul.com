import {isDeepStrictEqual} from "node:util";
import {candidateCommitPolicyDigest} from "./zoeVerifiedCandidateEvidence";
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
function readyProposal(state:ZoeAgentCheckpointState){return state.phase==="proposal-ready"&&state.sourceScope===undefined&&!state.pendingImage&&state.stagedEdits.length>0&&state.observations.at(-1)?.action!=="shopify_content_approval";}
export function verificationRetryCheckpointCurrent(state:ZoeAgentCheckpointState,digest:unknown){return (canRetryVerificationOnly(state)||readyProposal(state))&&typeof digest==="string"&&verificationRetryDraftDigest(state)===digest;}
/** Only an acknowledged checkpoint with the same durable phase and ordinal.
 * A ready source proposal resumes through the existing model-free reviewed
 * edit path. This predicate does not grant execution, verification or saving. */
export function recoverableGatewayCheckpoint(state:ZoeAgentCheckpointState,phase:ZoeAgentCheckpointState["phase"]|undefined,ordinal:number){
 return state.phase===phase&&state.nextStep===ordinal&&!state.pendingImage&&
   (state.phase==="working"||readyProposal(state)&&typeof state.proposalSummary==="string");
}
/** An initial remote response was lost before any product callback. Only
 * resume the exact already-restored ordinary working checkpoint; no fresh
 * task, approval, media, verification or standalone recovery is inferred. */
export function recoverableGatewayStartCheckpoint(state:ZoeAgentCheckpointState,expected:ZoeAgentCheckpointState){
 return state.sourceScope===undefined&&state.phase==="working"&&!state.shopifyApproval&&!state.shopifyMediaApproval&&
   state.observations.at(-1)?.action!=="shopify_content_approval"&&
   recoverableGatewayCheckpoint(state,"working",expected.nextStep)&&isDeepStrictEqual(state,expected);
}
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

/** Only the exact additions produced from the historical authoritative
 * workspace may bridge a revision. Compare node identities and bytes as well
 * as manifest bindings (including asset IDs and variant provenance). */
export function matchesCompatibilityRevision(
  expected:import("./editorReferenceWorkspace").EditorReferenceWorkspace,
  current:import("./editorReferenceWorkspace").EditorReferenceWorkspace,
  originalIds:ReadonlySet<string>,
){
  const before=expected.workspace,after=current.workspace;
  if(expected.sourceVersion<1||current.sourceVersion!==expected.sourceVersion+1||
    before.nodes.length===originalIds.size||before.nodes.length!==after.nodes.length||
    before.language!==after.language||before.entryFileId!==after.entryFileId||before.stdin!==after.stdin)return false;
  const actual=new Map(after.nodes.map(n=>[n.id,n]));
  const added=after.nodes.filter(n=>!originalIds.has(n.id));
  return before.nodes.every(n=>{
    const target=originalIds.has(n.id)?actual.get(n.id):added.find(a=>a.name===n.name&&a.parentId===n.parentId);
    return target?.kind===n.kind&&target.name===n.name&&target.parentId===n.parentId&&
      (n.kind==="folder"||target.kind==="file"&&target.content===n.content&&
        target.binary?.data===n.binary?.data&&target.binary?.mimeType===n.binary?.mimeType&&
        target.binary?.checksum===n.binary?.checksum&&target.binary?.sizeBytes===n.binary?.sizeBytes);
  });
}

/** A completed rejection can be replayed by the Runner journal. Only rotate
 * that correlation at a policy boundary, never for an in-flight dispatch,
 * transport uncertainty or a bounded automatic retry. */
function completedCompatibilityRejection(state:ZoeAgentCheckpointState){
  const previous=state.verificationInterruption;
  return state.phase==="verification-pending"&&!state.sourceScope&&!state.verificationPurpose&&
    !state.functionalVerification&&!state.shopifyDiscoveryBinding&&!state.databaseSchemaBinding&&
    previous?.reason==="runner-runtime-unverified"&&previous.attempt===undefined&&
    (previous.failureKind==="platform-contract"||state.verificationPause==="BROWSER_RESOURCE_UNAVAILABLE")&&
    previous;
}
export function obsoleteCompatibilityResult(state:ZoeAgentCheckpointState){
  const result=completedCompatibilityRejection(state);
  return !!result&&result.policySha256!==candidateCommitPolicyDigest(false,true);
}
export function unchangedCompatibilityRejection(state:ZoeAgentCheckpointState){
  const result=completedCompatibilityRejection(state);
  return result&&result.policySha256===candidateCommitPolicyDigest(false,true)
    ?state.verificationPause==="BROWSER_RESOURCE_UNAVAILABLE"?"resource":"health":null;
}
