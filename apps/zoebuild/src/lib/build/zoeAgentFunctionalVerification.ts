import {parseBrowserFunctionalChecks,type BrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
import {zoeGenerationStepPolicy} from "./zoeGenerationStepPolicy";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import type {TanstackCandidateBuildVerification} from "./zoeTanstackWorkerCandidate";

export function functionalVerificationEnabled():boolean {
  return zoeGenerationStepPolicy.ordinaryFunctionalTesting;
}
export function readAgentBrowserChecks(query:string):BrowserFunctionalChecks {
  if(Buffer.byteLength(query,"utf8")>8192)throw Error("Invalid browser plan");
  return parseBrowserFunctionalChecks(JSON.parse(query));
}
export function canonicalAgentBrowserChecks(value:unknown):boolean {
  try{return JSON.stringify(parseBrowserFunctionalChecks(value))===JSON.stringify(value);}catch{return false;}
}
export function exactFunctionalPass(value:TanstackCandidateBuildVerification,plan:BrowserFunctionalChecks):boolean {
  const smoke=value.runtimeSmoke;
  return value.state==="passed" && value.reason==="runner-passed" && value.browser==="smoke-passed" &&
    !!value.snapshotSha256 && /^[a-f0-9]{64}$/.test(value.snapshotSha256) && !!value.artifactSha256 && /^[a-f0-9]{64}$/.test(value.artifactSha256) &&
    smoke?.state==="passed" && smoke.browserSmoke==="passed" && smoke.artifactSha256===value.artifactSha256 &&
    smoke.functionalVerification?.planSha256===candidateCommitRequestDigest(plan) && smoke.functionalVerification.stepsPassed===plan.length;
}
export function functionalFailedStep(value:TanstackCandidateBuildVerification,plan:BrowserFunctionalChecks):number|null {
  const smoke=value.runtimeSmoke;
  if(value.state!=="not-run" || value.reason!=="runner-runtime-unverified" || value.browser!=="not-run" ||
    !value.snapshotSha256 || !/^[a-f0-9]{64}$/.test(value.snapshotSha256) || !value.artifactSha256 || !/^[a-f0-9]{64}$/.test(value.artifactSha256) ||
    smoke?.state!=="failed" || smoke.stage!=="browser" || smoke.browserDiagnostic!=="BROWSER_FUNCTIONAL_STEP_FAILED" || smoke.artifactSha256!==value.artifactSha256)return null;
  const f=smoke.functionalVerification;
  return f && f.planSha256===candidateCommitRequestDigest(plan) && Number.isSafeInteger(f.failedStep) && f.failedStep>=0 && f.failedStep<plan.length ? f.failedStep:null;
}

/** Narrow, auditable semantic correction; never a general test replacement.
 * The actual failed assertion is server-owned evidence, not model output. */
export type ZoeBrowserPlanCorrection=Readonly<{
  failedStep:number;originalText:string;role:"button"|"link"|"checkbox"|"radio"|"tab";draftSha256:string;
}>;
type FunctionalObservation=Readonly<{action:string;arguments:Record<string,unknown>;response:unknown}>;
export function latestFunctionalPlanFailure(plan:BrowserFunctionalChecks, observations:readonly FunctionalObservation[],draftSha256:string):number|null {
  if(!/^[a-f0-9]{64}$/.test(draftSha256))return null;
  for(const item of [...observations].reverse()){
    if(item.action!=="candidate-functional-rejected" || item.arguments.draftSha256!==draftSha256)continue;
    const r=item.response as {reason?:unknown;failedStep?:unknown;step?:unknown}|null;
    if(!r || r.reason!=="BROWSER_FUNCTIONAL_STEP_FAILED" || typeof r.failedStep!=="number" || !Number.isSafeInteger(r.failedStep) || r.failedStep<0 || r.failedStep>=plan.length || JSON.stringify(r.step)!==JSON.stringify(plan[r.failedStep]))return null;
    return r.failedStep;
  }
  return null;
}
export function correctFailedBrowserAssertion(current:BrowserFunctionalChecks, proposed:BrowserFunctionalChecks, failedStep:number|null,draftSha256:string,history:readonly ZoeBrowserPlanCorrection[]):ZoeBrowserPlanCorrection|null {
  if(failedStep===null || !Number.isSafeInteger(failedStep) || failedStep<0 || failedStep>=current.length || current.length!==proposed.length || !/^[a-f0-9]{64}$/.test(draftSha256) || history.some(c=>c.failedStep===failedStep))return null;
  if(!canonicalAgentBrowserChecks(current) || !canonicalAgentBrowserChecks(proposed))return null;
  const before=current[failedStep],after=proposed[failedStep];
  if(before?.op!=="assert-text" || after?.op!=="assert-role" || before.text!==after.name)return null;
  if(current.some((step,index)=>index!==failedStep && JSON.stringify(step)!==JSON.stringify(proposed[index])))return null;
  return {failedStep,originalText:before.text,role:after.role,draftSha256};
}
export function validBrowserPlanCorrections(value:unknown,plan:BrowserFunctionalChecks):value is readonly ZoeBrowserPlanCorrection[] {
  if(!Array.isArray(value)||value.length<1||value.length>plan.length)return false;
  const indices=new Set<number>();
  for(const item of value){
    if(!item||typeof item!=="object"||Array.isArray(item)||Object.keys(item).sort().join(",")!=="draftSha256,failedStep,originalText,role")return false;
    if(!Number.isSafeInteger(item.failedStep)||item.failedStep<0||item.failedStep>=plan.length||indices.has(item.failedStep)||typeof item.draftSha256!=="string"||!/^[a-f0-9]{64}$/.test(item.draftSha256))return false;
    const step=plan[item.failedStep];
    if(step?.op!=="assert-role"||step.name!==item.originalText||step.role!==item.role)return false;
    indices.add(item.failedStep);
  }
  return true;
}

// A new, operator-pinned verification epoch invalidates a prior mechanical
// rejection. Recheck exactly the previously submitted final candidate, once,
// before authorizing another paid model step. No browser/client proof is used.
export function functionalVerificationEpoch():string|null {
  const epoch=process.env.ZOEBUILD_VERIFICATION_EPOCH;
  return epoch && /^[A-Za-z0-9._-]{1,128}$/.test(epoch)?candidateCommitRequestDigest(epoch):null;
}
export function shouldReverifyFunctionalCandidate(plan:BrowserFunctionalChecks,observations:readonly FunctionalObservation[],draftSha256:string):boolean {
  const epoch=functionalVerificationEpoch();
  if(!epoch || latestFunctionalPlanFailure(plan,observations,draftSha256)===null)return false;
  const failed=[...observations].reverse().find(o=>o.action.startsWith("candidate-") && o.arguments.draftSha256===draftSha256);
  return failed?.action==="candidate-functional-rejected" && failed.arguments.verificationEpochSha256!==epoch;
}
export const FUNCTIONAL_REVERIFICATION_SUMMARY="Reverify existing functional candidate";
export const BUILD_REVERIFICATION_SUMMARY="Reverify existing build candidate";
export function functionalReverificationState(state:ZoeAgentCheckpointState):ZoeAgentCheckpointState|null {
  if(state.phase!=="working"||state.pendingImage||state.verifiedCandidate||state.functionalVerification!==true||!state.browserChecks||!state.stagedEdits.length||state.nextStep<1)return null;
  const digest=candidateCommitRequestDigest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)));
  if(!shouldReverifyFunctionalCandidate(state.browserChecks,state.observations,digest))return null;
  return {...state,phase:"verification-pending",proposalSummary:FUNCTIONAL_REVERIFICATION_SUMMARY};
}

/** Older observations lacking proof of final-candidate scope stay on the
 * normal resume path. A new deployment may recheck an exact known candidate. */
export function agentReverificationState(state:ZoeAgentCheckpointState):ZoeAgentCheckpointState|null {
  if(state.sourceScope!==undefined)return null;
  const functional=functionalReverificationState(state);
  if(functional)return functional;
  const epoch=functionalVerificationEpoch();
  if(!epoch || state.phase!=="working" || !state.stagedEdits.length ||
    state.pendingImage || state.verifiedCandidate || state.nextStep<1 ||
    (state.functionalVerification===true && !state.browserChecks))return null;
  const digest=candidateCommitRequestDigest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)));
  const last=[...state.observations].reverse().find(item=>item.arguments.draftSha256===digest);
  if(last?.arguments.verificationPurpose!=="final" || last.arguments.verificationEpochSha256===epoch ||
    !["candidate-build-rejected","candidate-build-investigation","candidate-runtime-rejected","candidate-browser-rejected","candidate-source-investigation"].includes(last.action))return null;
  return {...state,phase:"verification-pending",proposalSummary:BUILD_REVERIFICATION_SUMMARY};
}


/** Deterministic final verification of a stalled, unchanged working candidate.
 * A genuine intermediate pass is NOT a final receipt. Only the existing final
 * validator and complete frozen functional plan can produce a ready proposal.
 * The exact same transition is recomputed by the encrypted checkpoint store.
 */
export function agentStalledFinalizationState(state:ZoeAgentCheckpointState):ZoeAgentCheckpointState|null {
  if(state.sourceScope!==undefined)return null;
  if(state.phase!=="working" || state.functionalVerification!==true || !state.browserChecks ||
    !canonicalAgentBrowserChecks(state.browserChecks) || state.nextStep<1 || !state.stagedEdits.length ||
    state.pendingImage || state.verifiedCandidate || state.verificationPurpose || state.verificationPause || state.verificationInterruption)return null;
  const digest=candidateCommitRequestDigest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)));
  let index=state.observations.length-1;
  for(;index>=0;index--){const item=state.observations[index]!;if(item.action.startsWith("candidate-") && typeof item.arguments.draftSha256==="string")break;}
  if(index<0)return null;
  const pass=state.observations[index]!;
  if(pass.action!=="candidate-intermediate-passed" || pass.arguments.draftSha256!==digest ||
    (pass.response as {state?:unknown}|null)?.state!=="passed")return null;
  const tail=state.observations.slice(index+1);
  if(tail.length<3)return null;
  const ranges=new Map<string,Array<{start:number;end:number}>>();
  let repeated=false;
  const drafts=new Map(state.stagedEdits.map(edit=>[edit.path,edit.content]));
  for(const item of tail){
    // No source edit, pending media, changed plan, rejected action, or other
    // evidence can be silently treated as a read-only completion stall.
    if(item.action!=="read_staged")return null;
    const {path,offset,limit}=item.arguments;
    if(typeof path!=="string" || typeof offset!=="number" || !Number.isSafeInteger(offset) || offset<0 ||
      typeof limit!=="number" || !Number.isSafeInteger(limit) || limit<1 || limit>24000)return null;
    const source=drafts.get(path);
    if(source===undefined || offset>=source.length)return null;
    const content=source.slice(offset,offset+limit),end=offset+content.length;
    const response=item.response as {path?:unknown;source?:unknown;offset?:unknown;content?:unknown;error?:unknown}|null;
    if(!response || response.error!==undefined || response.path!==path || response.source!=="staged" || response.offset!==offset || response.content!==content)return null;
    const seen=ranges.get(path)??[];
    if(seen.some(range=>range.start<=offset && range.end>=end))repeated=true;
    seen.push({start:offset,end});ranges.set(path,seen);
  }
  if(!repeated)return null;
  return {...state,phase:"verification-pending",proposalSummary:"Verify existing working draft against its functional plan"};
}
