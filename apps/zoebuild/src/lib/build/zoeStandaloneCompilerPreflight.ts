import {readStandaloneDraftVerificationPlan,readStandaloneRepairVerificationPlan} from "./standaloneDraftVerificationPlan";
import {inspectZoeDraftStructuralCompiler,type ZoeDraftSyntaxDiagnostic} from "./zoeDraftSyntax";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {ZOE_AGENT_MAX_NEXT_STEP} from "./zoeAgentStepBudget";
import {previouslyRejectedStandaloneCandidate} from "./standaloneRepairContinuation";
import type {RunnerBuildDiagnostic} from "@zoeskoul/platform-server/server/runnerClient";

export type StandaloneFullCompilerLocation=Readonly<{code:string;path:string;line?:number;column?:number;subject?:string}>;
/** Only a completed, authenticated build-tool rejection can hand off source
 * repair. Capacity, timeout, OOM and incomplete probes are recovery problems,
 * not source diagnoses. RunnerHttpError identity is checked by the caller. */
export function standaloneCompilerFailureEvidence(d:RunnerBuildDiagnostic|undefined){
 if(!d||d.stage!=="build"||d.category!=="nonzero-exit"||d.oomKilled||d.timedOut||d.logProbe!=="available"||d.exitCode===null||!Number.isSafeInteger(d.exitCode)||d.exitCode<1||d.exitCode>255||!d.buildFeedback)return null;
 return d.buildFeedback.tool==="tsc"?d.compilerDiagnostics:d.buildFeedback.tool==="vite"?d.buildFeedback.issues:null;
}
const positiveLocation=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=1&&value<=1000000;
/** Intersect the existing authenticated Runner diagnostic envelope with the
 * exact staged source. Vite may report an importer and a module/export subject
 * without coordinates. Retain that evidence without inventing line numbers.
 * This is also the canonical normalization for the checkpoint CAS transition. */
export function standaloneFullCompilerLocations(previous:ZoeAgentCheckpointState,value:unknown):StandaloneFullCompilerLocation[]{
 if(!Array.isArray(value)||value.length>16)return [];
 const sources=new Map(previous.stagedEdits.map(x=>[x.path,x.content]));
 const result:StandaloneFullCompilerLocation[]=[];
 for(const item of value){
  if(!item||typeof item.code!=="string"||typeof item.path!=="string"||!sources.has(item.path))continue;
  const {code,path}=item,source=sources.get(path)!;
  if(/^TS\d{4,5}$/.test(code)){
   if(positiveLocation(item.line)&&positiveLocation(item.column))result.push({code,path,line:item.line,column:item.column});
   continue;
  }
  // No raw log prose or generic, unlocated build failure may open AI repair.
  if(!["UNRESOLVED_IMPORT","MISSING_EXPORT","SYNTAX_ERROR","ASSET_RESOLUTION"].includes(code)||
    (item.line!=null&&!positiveLocation(item.line))||(item.column!=null&&(!positiveLocation(item.column)||!positiveLocation(item.line))))continue;
  const subject=typeof item.subject==="string"&&(
    code==="UNRESOLVED_IMPORT"&&/^[A-Za-z0-9_@./#-]{1,160}$/.test(item.subject)&&!item.subject.startsWith("/")&&(source.includes(`"${item.subject}"`)||source.includes(`'${item.subject}'`))||
    code==="MISSING_EXPORT"&&/^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(item.subject)&&new RegExp(`(?:^|[^A-Za-z0-9_$])${item.subject.replace(/[$]/g,"\\$")}(?:$|[^A-Za-z0-9_$])`).test(source))?item.subject:undefined;
  if(!positiveLocation(item.line)&&!subject)continue;
  result.push({code,path,...(positiveLocation(item.line)?{line:item.line}:{}),...(positiveLocation(item.column)?{column:item.column}:{}),...(subject?{subject}:{})});
 }
 return result;
}

/** Same-ordinal transition, only on an independently authenticated signed
 * candidate. Recompute structural evidence locally or consume bounded server-authenticated full-compiler locations; never accept browser
 * diagnostic text. No compiler emit, code execution, dependency install or DB. */
export function reopenStandaloneCompilerPreflight(previous:ZoeAgentCheckpointState,snapshotSha256:string,full?:readonly StandaloneFullCompilerLocation[]):ZoeAgentCheckpointState|null{
 const p=previous.standaloneDependencyPreparation,last=previous.observations.at(-1);
 const digest=candidateCommitRequestDigest([...previous.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)));
 if(previous.sourceScope!=="standalone-draft"||previous.phase!=="working"||!p||!previous.stagedEdits.length||!Number.isSafeInteger(previous.nextStep)||previous.nextStep<0||previous.nextStep>=ZOE_AGENT_MAX_NEXT_STEP||last?.action!=="standalone-draft-prepared"||last.arguments.draftSha256!==digest||p.draftSha256!==digest||p.snapshotSha256!==snapshotSha256||! /^[a-f0-9]{64}$/.test(snapshotSha256))throw Error("AGENT_CHECKPOINT_CONFLICT");
 const diagnostics:(ZoeDraftSyntaxDiagnostic|StandaloneFullCompilerLocation)[]=full===undefined?[]:standaloneFullCompilerLocations(previous,full);
 if(full===undefined)for(const file of [...previous.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path))){
  if(diagnostics.length>=16)break;
  diagnostics.push(...inspectZoeDraftStructuralCompiler(file.path,file.content).slice(0,16-diagnostics.length));
 }
 if(!diagnostics.length)return null;
 const verificationPlan=readStandaloneDraftVerificationPlan(previous);
 const {standaloneDependencyPreparation:_,...retained}=previous;
 return {...retained,observations:[...previous.observations,{action:"standalone-compiler-preflight-rejected",arguments:{draftSha256:digest,snapshotSha256},response:{diagnostics,...(verificationPlan?{verificationPlan}:{}),instruction:full===undefined?"The exact private draft failed an isolated per-file TypeScript compiler preflight. Inspect the staged files at the reported locations and correct the actual source. Preserve working code and the original requirements. These are limited local diagnostics, not a full project build or runtime result. Propose the corrected draft for fresh signed preparation and full verification.":"The exact private draft failed full isolated compilation. Inspect the staged files at the reported compiler codes, locations or source-confirmed import/export subjects. Correct actual source, preserve completed code and original requirements, then propose the corrected draft for fresh signed full verification. Do not treat an unlocated diagnostic as a precise source position. No runtime or source save was granted."}}]};
}

/** Reassemble an already submitted standalone candidate after exact source repair.
 * This only prepares unverified source; all candidate admission and runtime checks
 * remain in the caller. Browser repair must preserve the original functional plan
 * and may only patch staged application source, not dependency or schema controls. */
export function finalizeStandaloneRepair(previous:ZoeAgentCheckpointState,compilerOnly=false):ZoeAgentCheckpointState|null{
 if(previous.sourceScope!=="standalone-draft"||previous.phase!=="working"||previous.standaloneDependencyPreparation||previous.verifiedCandidate||previous.pendingImage||previous.verificationPause||previous.verificationInterruption||previous.proposalSummary!==undefined||!previous.stagedEdits.length||!Number.isSafeInteger(previous.nextStep)||previous.nextStep<1||previous.nextStep>ZOE_AGENT_MAX_NEXT_STEP)return null;
 const observations=previous.observations;
 let index=observations.length-1;
 for(;index>=0;index--)if(["standalone-draft-prepared","standalone-compiler-preflight-rejected","standalone-browser-rejected"].includes(observations[index]!.action))break;
 if(index<1)return null;
 const rejection=observations[index]!,submitted=observations[index-1]!;
 const browser=rejection.action==="standalone-browser-rejected";
 if(rejection.action!=="standalone-compiler-preflight-rejected"&&(!browser||compilerOnly))return null;
 const original=rejection.arguments.draftSha256,snapshot=rejection.arguments.snapshotSha256;
 const completion=submitted.response as {state?:unknown;summary?:unknown;stagedFileCount?:unknown}|null;
 if(typeof original!=="string"||! /^[a-f0-9]{64}$/.test(original)||typeof snapshot!=="string"||! /^[a-f0-9]{64}$/.test(snapshot)||submitted.action!=="standalone-draft-prepared"||submitted.arguments.draftSha256!==original||completion?.state!=="unverified-draft"||typeof completion.summary!=="string"||completion.stagedFileCount!==previous.stagedEdits.length)return null;
 const current=candidateCommitRequestDigest([...previous.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)));
 if(current===original)return null;
 const drafts=new Map(previous.stagedEdits.map(edit=>[edit.path,edit.content]));
 if(drafts.size!==previous.stagedEdits.length)return null;
 const verificationPlan=readStandaloneRepairVerificationPlan(observations);
 if(previouslyRejectedStandaloneCandidate(observations,"draftSha256",current,verificationPlan?.browserSha256))return null;
 const targets=new Set<string>();
 if(browser){
  const priorPlan=(submitted.response as {verificationPlan?:unknown}|null)?.verificationPlan;
  const failed=(rejection.response as {failedStep?:unknown;assertion?:unknown}|null);
  const step=failed?.failedStep;
  if(!verificationPlan||JSON.stringify(priorPlan)!==JSON.stringify(verificationPlan)||rejection.arguments.planSha256!==verificationPlan.browserSha256||
     typeof rejection.arguments.attemptId!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(rejection.arguments.attemptId)||
     typeof rejection.arguments.artifactSha256!=="string"||! /^[a-f0-9]{64}$/.test(rejection.arguments.artifactSha256)||
     typeof step!=="number"||!Number.isSafeInteger(step)||step<0||step>=verificationPlan.browserChecks.length||JSON.stringify(failed?.assertion)!==JSON.stringify(verificationPlan.browserChecks[step]))return null;
  for(const path of drafts.keys())if(path.startsWith("src/")&&/\.(?:[cm]?[jt]s|[jt]sx|css)$/.test(path))targets.add(path);
 }else{
  const diagnostics=(rejection.response as {diagnostics?:unknown}|null)?.diagnostics;
  if(!Array.isArray(diagnostics)||!diagnostics.length)return null;
  for(const item of diagnostics){if(!item||typeof item.path!=="string")return null;targets.add(item.path);}
 }
 if([...targets].some(path=>!drafts.has(path)))return null;
 let patched=false;
 for(const item of observations.slice(index+1)){
  const r=item.response as {error?:unknown;paths?:unknown;path?:unknown;source?:unknown;content?:unknown;offset?:unknown}|null;
  if(!r||typeof r!=="object"||Array.isArray(r))return null;
  if(item.action==="patch"){
   // Exact patch batches are atomic. A rejected batch cannot modify source.
   // Keep the negative observation, but do not let it veto a later repair.
   if(r.error!==undefined){
    if(typeof r.error!=="string"||!["PATCH_ANCHOR_AMBIGUOUS","PATCH_ANCHOR_MISSING","PATCH_SELECTOR_INVALID","PATCH_SELECTOR_MIXED","PATCH_SOURCE_STALE","PATCH_RANGE_MISMATCH","PATCH_RANGE_OVERLAP","EMPTY_PATCHES","PROTECTED_DRAFT_PATH","EXISTING_SOURCE_NOT_FULLY_READ"].includes(r.error)||r.paths!==undefined)return null;
    continue;
   }
   if(!Array.isArray(r.paths)||!r.paths.length||r.paths.some(path=>typeof path!=="string"||!targets.has(path))||(browser&&(r as {stagedFileCount?:unknown}).stagedFileCount!==drafts.size))return null;
   patched=true;continue;
  }
  // These observations are generated by the trusted agent after no source
  // mutation. Never treat them as evidence of a successful repair.
  if(item.action==="model-step-rejected"){
   const rejected=r as {reason?:unknown;stagedFileCount?:unknown};
   if(!["INVALID_ACTION","OUTPUT_LIMIT","RESPONSE_ENVELOPE"].includes(String(rejected.reason))||rejected.stagedFileCount!==previous.stagedEdits.length)return null;
   continue;
  }
  if(["list","read","read_many","inspect","search"].includes(item.action))continue;
  if(item.action!=="read_staged"||typeof item.arguments.path!=="string"||!drafts.has(item.arguments.path))return null;
  if(r.error!==undefined){if(typeof r.error!=="string")return null;continue;}
  if(r.path!==item.arguments.path||r.source!=="staged")return null;
 }
 if(!patched)return null;
 // Recompute against every exact current file. Do not interpret an earlier
 // diagnostic disappearing from the model context as a successful repair.
 if(previous.stagedEdits.some(file=>inspectZoeDraftStructuralCompiler(file.path,file.content).length>0))return null;
 return {...previous,observations:[...observations,{action:"standalone-draft-prepared",arguments:{draftSha256:current,...(browser?{browserRepairFrom:original}:{compilerRepairFrom:original})},response:{state:"unverified-draft",stagedFileCount:previous.stagedEdits.length,summary:`Previously submitted standalone draft after ${browser?"browser":"compiler"} repair; limited structural preflight passed. Full isolated compilation and runtime verification required.`,...(verificationPlan?{verificationPlan}:{})}}]};
}
/** Explicit compiler-only recovery retains its original narrow semantics. */
export function finalizeStandaloneCompilerRepair(previous:ZoeAgentCheckpointState):ZoeAgentCheckpointState|null{
 return finalizeStandaloneRepair(previous,true);
}
