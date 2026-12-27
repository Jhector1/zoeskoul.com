import type {ZoeSourceSaveWarning} from "./zoeSourceSaveWarning";
import {failureKinds,type VerificationFailureKind} from "./verificationFailure";
import type {TanstackCandidateBuildVerification} from "./zoeTanstackWorkerCandidate";
import {isPreparationDiagnosticCode} from "./zoePreparationRecovery";
import {ZOE_AGENT_MAX_NEXT_STEP} from "./zoeAgentStepBudget";
import type {ZoeBrowserPlanCorrection} from "./zoeAgentFunctionalVerification";
import type {ZoeMediaPlacementReceipt} from "./zoeMediaPlacement";
import type {ZoeAgentImageIntent} from "./zoeAgentMediaIntent";
import type {BrowserFunctionalChecks,TanstackWorkerBrowserDiagnosticV1} from "@zoeskoul/build-executor-contracts";

/** Closed, diagnostic-only evidence. It cannot authorize repair or a save. */
export type ZoeAgentVerificationInterruption=Readonly<{
  verificationId:string;
  reason:TanstackCandidateBuildVerification["reason"];
  verifierState:TanstackCandidateBuildVerification["state"];
  attempt?:number;
  maxAttempts?:number;
  nextEligibleAt?:number|null;
  deadlineAt?:number;
  recoveryStage?:"preparation";
  preparationCode?:string;
  failureKind?:VerificationFailureKind;
  policySha256?:string;
}>;
const verificationReasons:readonly TanstackCandidateBuildVerification["reason"][]=["runner-passed","runner-build-rejected","runner-runtime-rejected","runner-runtime-unverified","preparation-unavailable","capacity","unavailable","runner-unauthorized","runner-not-found","runner-timeout","runner-service-error","runner-transport","runner-response-mismatch","runner-configuration","commerce-authority-unavailable"];
export function isZoeAgentVerificationInterruption(value:unknown):value is ZoeAgentVerificationInterruption {
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const v=value as Partial<ZoeAgentVerificationInterruption>;
  if(Object.hasOwn(v,"preparationCode")&&(v.reason!=="preparation-unavailable"||!isPreparationDiagnosticCode(v.preparationCode)))return false;
  if(Object.hasOwn(v,"recoveryStage")&&(v.recoveryStage!=="preparation"||!isPreparationDiagnosticCode(v.preparationCode)))return false;
  if(Object.hasOwn(v,"failureKind")&&(!v.failureKind||!failureKinds.includes(v.failureKind)))return false;
  if(Object.hasOwn(v,"policySha256")&&(v.reason!=="runner-runtime-unverified"||
    typeof v.policySha256!=="string"||!/^[a-f0-9]{64}$/.test(v.policySha256)))return false;
  const keys=Object.keys(v).filter(k=>k!=="policySha256"&&k!=="failureKind"&&k!=="preparationCode"&&k!=="recoveryStage").sort().join(","),withRecovery=keys==="attempt,deadlineAt,maxAttempts,nextEligibleAt,reason,verificationId,verifierState";
  if(v.recoveryStage!==undefined&&!withRecovery)return false;
  return (keys==="reason,verificationId,verifierState"||withRecovery) && typeof v.verificationId==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.verificationId) &&
    verificationReasons.includes(v.reason as TanstackCandidateBuildVerification["reason"]) &&
    (v.verifierState==="not-run"||v.verifierState==="failed"||v.verifierState==="passed") && (!withRecovery||
      (typeof v.attempt==="number"&&Number.isSafeInteger(v.attempt)&&v.attempt>=1&&typeof v.maxAttempts==="number"&&Number.isSafeInteger(v.maxAttempts)&&v.maxAttempts>=v.attempt&&v.maxAttempts<=8&&
       (v.nextEligibleAt===null||(typeof v.nextEligibleAt==="number"&&Number.isSafeInteger(v.nextEligibleAt)&&v.nextEligibleAt>=1))&&typeof v.deadlineAt==="number"&&Number.isSafeInteger(v.deadlineAt)&&v.deadlineAt>=1));
}

/** Private server-owned dependency preparation. The saved source and staged
 * edits remain the source of truth; only the approved lock bytes are retained.
 * This is not a build receipt, credential grant or source promotion. */
export type ZoeStandaloneDependencyPreparation=Readonly<{
  format:1;
  sourceSha256:string;
  specificationSha256:string;
  draftSha256:string;
  snapshotSha256:string;
  dependencyMode:"reused"|"resolved";
  lockfile:string;
  approval:string;
  /** Trusted dependency preparation, not model-supplied evidence. */
  commerceRequired?:true;
}>;
const sha256Pattern=/^[a-f0-9]{64}$/;
export function isZoeStandaloneDependencyPreparation(value:unknown):value is ZoeStandaloneDependencyPreparation {
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const v=value as Record<string,unknown>;
  return (Object.keys(v).sort().join(",")==="approval,dependencyMode,draftSha256,format,lockfile,snapshotSha256,sourceSha256,specificationSha256"|| (v.commerceRequired===true&&Object.keys(v).sort().join(",")==="approval,commerceRequired,dependencyMode,draftSha256,format,lockfile,snapshotSha256,sourceSha256,specificationSha256"))&&v.format===1&&[v.sourceSha256,v.specificationSha256,v.draftSha256,v.snapshotSha256].every(h=>typeof h==="string"&&sha256Pattern.test(h))&&
    (v.dependencyMode==="reused"||v.dependencyMode==="resolved")&&typeof v.lockfile==="string"&&v.lockfile.trim().length>0&&typeof v.approval==="string"&&v.approval.trim().length>0;
}

/** Private, unverified working state. Never use this as source authority. */
export type ZoeAgentCheckpointState = Readonly<{
  /** Internal unverified full-stack draft; not a verified proposal or runtime grant. */
  sourceScope?: "standalone-draft";
  /** Frozen server policy: false selects deterministic rendering, not functional testing. */
  standaloneFunctionalTesting?: false;
  standaloneDependencyPreparation?: ZoeStandaloneDependencyPreparation;
  /** Byte target learned from a typed pre-dispatch context refusal; not a token
   * or spending authorization. Persisted only with the consumed ordinal. */
  standaloneCompilerContextUserBytes?: number;
  nextStep: number;
  phase: "working" | "media-pending" | "verification-pending" | "proposal-ready";
  stagedEdits: readonly Readonly<{path:string;content:string;create:boolean}>[];
  fullyReadPaths: readonly string[];
  inspected: readonly (readonly [string, readonly Readonly<{start:number;end:number}>[]])[];
  observations: readonly Readonly<{action:string;arguments:Record<string,unknown>;response:unknown}>[];
  responseCorrections: number;
  /** Frozen tool schema for retry-stable paid text ordinals. Absent on existing tasks. */
  mediaReuse?: true;
  /** Hash of the exact Shopify test store, connection and scopes. No secrets. */
  shopifyDiscoveryBinding?: string;
  /** Frozen binding for the development database catalog-only tool. */
  databaseSchemaBinding?: string;
  /** Frozen for new tasks; approval proposals are not execution authority. */
  shopifyApproval?: true;
  /** Independent admission of the media approval tool for retry-stable ordinals. */
  shopifyMediaApproval?: true;
  /** Frozen admission for new metered tasks; never silently upgrade a replay. */
  functionalVerification?: true;
  /** Frozen public action-update response contract. Absent on older tasks. */
  publicProgress?: true;
  browserChecks?: BrowserFunctionalChecks;
  /** Original assertion and exact failed draft retained across context compaction. */
  browserPlanCorrections?: readonly ZoeBrowserPlanCorrection[];
  /** Explicit owner-authorized existing-image optimization, never new generation. */
  mediaOptimization?: true;
  /** Generation schema is independently frozen; pending intent is never source authority. */
  mediaGeneration?: true;
  /** Frozen for new, ordinary initial builds only. Legacy/required media stays fail-closed. */
  optionalImageGeneration?: true;
  pendingImage?: ZoeAgentImageIntent;
  reasoningSummary?: string;
  proposalSummary?: string;
  /** Authenticated evidence only for the exact final proposal. */
  verifiedCandidate?: TanstackCandidateBuildVerification;
  sourceSaveWarning?: ZoeSourceSaveWarning;
  /** Intermediate verification never authorizes final proposal promotion. */
  verificationPurpose?: "intermediate";
  /** Exact browser failure observed on the current pending candidate. Not a repair authorization. */
  verificationPause?: Exclude<TanstackWorkerBrowserDiagnosticV1,"BROWSER_PAGE_EXCEPTION"|"BROWSER_HYDRATION_MISMATCH">;
  verificationInterruption?: ZoeAgentVerificationInterruption;
}>;

export type ZoeAgentCheckpointDraft = Readonly<{
  format: 1;
  userRequest: string;
  conversation: readonly unknown[];
  requestedPage: string | null;
  /** Server-owned funding lane, absent on pre-resume checkpoints. */
  funding?: "free_generation" | "paid";
  /** Frozen exact owner-read native media selection; never supplied by the browser on resume. */
  placementReceipt?: ZoeMediaPlacementReceipt;
  savedRepair?: import("./zoeSavedRepairScope").ZoeSavedRepairScope;
  state: ZoeAgentCheckpointState;
}>;

/** A capability change is a new instruction for the next unconsumed ordinal,
 * not a new task or a source revision. The store separately fences billing. */
export function canUpgradeZoeAgentExistingMedia(state:ZoeAgentCheckpointState):boolean {
  return state.sourceScope===undefined && (state.phase==="working" || state.phase==="verification-pending") &&
    Number.isSafeInteger(state.nextStep) && state.nextStep>=0 && state.nextStep<ZOE_AGENT_MAX_NEXT_STEP &&
    !state.pendingImage && !state.mediaOptimization && state.observations.at(-1)?.action!=="shopify_content_approval";
}
export function upgradeZoeAgentExistingMediaState(state:ZoeAgentCheckpointState):ZoeAgentCheckpointState {
  if(!canUpgradeZoeAgentExistingMedia(state))throw Error("AGENT_CHECKPOINT_MEDIA_UPGRADE_CONFLICT");
  const {proposalSummary,verificationPurpose,verificationPause,verificationInterruption,mediaGeneration,optionalImageGeneration:_,...retained}=state;
  return {...retained,phase:"working",mediaReuse:true,mediaOptimization:true,
    observations:[...state.observations,{action:"existing-media-capability-upgraded",arguments:{},response:{
      previousPhase:state.phase,previousMediaGeneration:mediaGeneration===true,...(proposalSummary===undefined?{}:{proposalSummary}),
      ...(verificationPurpose?{verificationPurpose}:{}),...(verificationPause?{verificationPause}:{}),
      instruction:"The owner authorized reuse and local optimization of existing project images, not new image generation. Preserve the staged application. Inspect relevant staged image references and use media_list and media_select for suitable existing assets. Replace unsupported external image references when appropriate to the original request. Re-verify the resulting draft before final proposal."}}]};
}

/** Route-side compare-and-swap handoff after a verifier persisted its attempt.
 * A diagnostic refresh is the ONLY permissible difference; the database writer
 * still receives the exact latest state and performs its encrypted digest CAS. */
export function reconcileVerificationCheckpoint(previous:ZoeAgentCheckpointState,current:ZoeAgentCheckpointState):ZoeAgentCheckpointState|null{
  if(previous.phase!=="verification-pending"||current.phase!=="verification-pending")return null;
  if(previous.verificationInterruption&&previous.verificationInterruption.verificationId!==current.verificationInterruption?.verificationId)return null;
  const strip=(state:ZoeAgentCheckpointState)=>{const {verificationInterruption:_,...rest}=state;return JSON.stringify(rest);};
  return strip(previous)===strip(current)&&(!current.verificationInterruption||isZoeAgentVerificationInterruption(current.verificationInterruption))?current:null;
}
