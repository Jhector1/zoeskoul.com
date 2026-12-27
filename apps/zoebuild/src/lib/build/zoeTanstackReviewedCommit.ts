import {createRegisteredWorkerVerificationJob} from "@zoeskoul/build-preparation";
import {isSourceSaveWarning,type ZoeSourceSaveWarning} from "./zoeSourceSaveWarning";
import {sourceOnlyWorkspaceAllowed} from "./zoeSourceOnlySave";
import {hasRetainableCandidateEvidence,candidateCommitPolicyDigest} from "./zoeVerifiedCandidateEvidence";
import {prepareCompatibleProject} from "@zoeskoul/build-preparation";
import {resolveVerificationPolicy} from "./operationVerificationPolicy";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import type { createRegisteredProductionBuildJob } from "@zoeskoul/build-preparation";
import {
  applyZoeEditsToWorkspace,
  validateZoeEdits,
  ZoeEditInputError,
} from "./zoeTargetedSourceEdit";
import type {
  verifyTanstackWorkerEditCandidate,
  TanstackCandidateBuildVerification,
} from "./zoeTanstackWorkerCandidate";

import { isSingleExistingZoeStylesheetEdit } from "./zoeAutoApplyStyleEdit";
import { isTanstackSourceWorkspace } from "./zoeTanstackSourcePolicy";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import { hasPassedZoeAgentRuntime } from "./zoeAgentBuildFeedback";

type Specification = Parameters<typeof createRegisteredProductionBuildJob>[0]["specification"];
type VerifyInput = Parameters<typeof verifyTanstackWorkerEditCandidate>[0];
import type {VerifiedManagedVariantNode} from "./managedBinaryStaging";
type NativeCandidate=Readonly<{workspace:WorkspaceStateV2;verifiedVariants:readonly VerifiedManagedVariantNode[]}>;
type PersistInput = Readonly<{workspace: WorkspaceStateV2; baseVersion: number;verifiedVariants?:readonly VerifiedManagedVariantNode[]}>;

export type TanstackReviewedCommitOutcome =
  | Readonly<{kind:"saved"; sourceVersion:number; verification:TanstackCandidateBuildVerification|null; nativeMediaApplied?:true}>
  | Readonly<{kind:"not-verified"; verification:TanstackCandidateBuildVerification}>
  | Readonly<{kind:"not-found"; verification:TanstackCandidateBuildVerification|null}>;

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Validate the reviewed, browser-submitted edits against the current owner-read
 * source and assemble the exact candidate. Eligible local-development presentation
 * saves share manual editing semantics; all other edits require trusted compilation.
 * Both use the same owner- and baseVersion-scoped persistence port. No AI call here.
 *
 * Persist MUST use an atomic, baseVersion-CAS writer: a successful compilation
 * is not a reservation of the project version. If another edit wins during
 * compilation, that transaction must reject the stale candidate.
 */
export async function commitVerifiedTanstackReviewedEdit(
  input: Readonly<{
    userId:string;
    buildProjectId:string;
    workspace:WorkspaceStateV2;
    edits:unknown;
    specification:Specification;
    sourceVersion:number;
    baseVersion:number;
    verificationId:string;
    requireRuntimeReceipt?:boolean;
    sourceOnlyWarning?:ZoeSourceSaveWarning;
    /** Trusted server rollout policy, never a browser request field. */
    allowDevelopmentStylesheetSave?:boolean;
    /** Independent server-owned local presentation rollout. */
    allowDevelopmentPresentationSave?:boolean;
    /** Server-owned local development rollout; never a browser request field. */
    allowDevelopmentCreationSave?:boolean;
  }>,
  dependencies: Readonly<{
    prepareInitialCandidate?:(workspace:WorkspaceStateV2)=>Promise<WorkspaceStateV2>;
    prepareNative?:(workspace:WorkspaceStateV2)=>Promise<NativeCandidate|null>;
    verify:(request:VerifyInput)=>Promise<TanstackCandidateBuildVerification>;
    persist:(request:PersistInput)=>Promise<{sourceVersion:number}|null>;
  }>,
):Promise<TanstackReviewedCommitOutcome> {
  if (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < 0 || (input.baseVersion===0 && (!dependencies.prepareInitialCandidate || input.requireRuntimeReceipt!==true)) ||
      input.baseVersion !== input.sourceVersion) {
    throw new ZoeEditInputError("BUILD_EDIT_STALE", "A newer source version exists. No source was saved.");
  }
  const started = performance.now();
  const validatedEdits = validateZoeEdits(input.workspace, input.edits);
  const edited = prepareCompatibleProject(applyZoeEditsToWorkspace(input.workspace, validatedEdits),input.sourceVersion,input.specification.stackId).workspace;
  const native=await dependencies.prepareNative?.(edited) ?? null;
  if(native && !native.verifiedVariants.length)throw new ZoeEditInputError("BUILD_EDIT_INVALID","No verified native media bindings were prepared.");
  const candidate=input.baseVersion===0?await dependencies.prepareInitialCandidate!(native?.workspace??edited):native?.workspace??edited;
  const paths = new Set(input.workspace.nodes.filter(node => node.kind === "file" && !node.binary)
    .map(node => pathOf(input.workspace.nodes, node.id)));
  const tanstack = isTanstackSourceWorkspace(paths);
  const policy=resolveVerificationPolicy({boundary:"review",before:input.workspace,after:candidate,
    allowLocalStyle:!native&&input.baseVersion>0&&!input.requireRuntimeReceipt&&process.env.ZOEBUILD_AGENT_BROWSER_VERIFICATION!=="1"&&
      input.allowDevelopmentStylesheetSave===true&&tanstack&&isSingleExistingZoeStylesheetEdit(validatedEdits)});
  const developmentSave=policy.kind==="local-style";
  const validatedAt = performance.now();
  const lane = developmentSave ? "development-edit" : "worker";
  let verifiedAt = validatedAt;
  function report(success: boolean, verification?:TanstackCandidateBuildVerification) {
    const smoke=verification?.runtimeSmoke;
    const failedBrowser=smoke?.state==="failed"&&smoke.stage==="browser"?smoke:undefined;
    if (process.env.NODE_ENV === "development") console.info("[ZOE-AI-SAVE]", JSON.stringify({
      sourceVersion:input.sourceVersion, lane, success, files:validatedEdits.length,
      validationMs:Math.round(validatedAt-started), verificationMs:Math.round(verifiedAt-validatedAt),
      persistenceMs:Math.round(performance.now()-verifiedAt), totalMs:Math.round(performance.now()-started),
      ...(verification?{verificationId:verification.verificationId,verificationState:verification.state,verificationReason:verification.reason,
        receiptFailureStage:verification.receiptFailureStage??null,runtimeStage:smoke?.state==="failed"?smoke.stage:null,
        browserDiagnostic:failedBrowser?.browserDiagnostic??null,failedStep:failedBrowser?.functionalVerification?.failedStep??null}:{}),
    }));
  }
  let verifiedReceipt: TanstackCandidateBuildVerification | null = null;
  if(input.sourceOnlyWarning){
    if(!isSourceSaveWarning(input.sourceOnlyWarning)||native||!sourceOnlyWorkspaceAllowed(input.workspace,input.specification)||!sourceOnlyWorkspaceAllowed(candidate,input.specification))
      throw new ZoeEditInputError("BUILD_EDIT_INVALID","Source-only saving is unavailable for this candidate.");
    // Verify the registered source/dependency contract, not a runtime artifact.
    createRegisteredWorkerVerificationJob({workspace:candidate,specification:input.specification,sourceVersion:input.sourceVersion,buildProjectId:input.buildProjectId});
  } else if (!developmentSave) {
    const verification = await dependencies.verify({
      requireRuntimeReceipt:true,
      ...(native ? {nativeCandidateWorkspace:candidate} : {}),
      ...(input.baseVersion===0?{preparedInitialWorkspace:candidate}:{}),
      userId:input.userId,
      buildProjectId:input.buildProjectId,
      workspace:input.workspace,
      edits:validatedEdits,
      specification:input.specification,
      sourceVersion:input.sourceVersion,
      verificationId:input.verificationId,
    });
    verifiedAt = performance.now();
    // A mere "passed" flag (including one from a future incorrectly wired
    // verifier) cannot authorize the write. Require full matching provenance.
    if (verification.state !== "passed" || verification.reason !== "runner-passed" ||
        verification.sourceVersion !== input.sourceVersion ||
        verification.verificationId !== input.verificationId ||
        !hasPassedZoeAgentRuntime(verification) ||
        (verification.outcome==="saved-with-warnings"&&(!hasRetainableCandidateEvidence(verification)||
          verification.commitBinding.ownerId!==input.userId||verification.commitBinding.projectId!==input.buildProjectId||
          verification.commitBinding.policySha256!==candidateCommitPolicyDigest(!!native,true))) ||
        !verification.snapshotSha256 || !SHA256_HEX.test(verification.snapshotSha256) ||
        !verification.artifactSha256 || !SHA256_HEX.test(verification.artifactSha256)) {
      // A malformed success-shaped receipt must never surface as a "passed"
      // verification in the HTTP response, even though persistence is blocked.
      const rejected:TanstackCandidateBuildVerification=verification.state === "passed"
        ? {...verification,outcome:"verification-blocked",state:"not-run",reason:"runner-response-mismatch",artifactSha256:null}
        : verification;
      report(false,rejected);
      return {kind:"not-verified",verification:rejected};
    }
    verifiedReceipt = verification;
  }
  // Only the server-computed candidate is passed to the existing transaction;
  // untrusted verification and source objects are not HTTP inputs to persist.
  const saved = await dependencies.persist({workspace:candidate,baseVersion:input.baseVersion,...(native?{verifiedVariants:native.verifiedVariants}:{})});
  if (!saved) { report(false); return {kind:"not-found",verification:verifiedReceipt}; }
  if (!Number.isSafeInteger(saved.sourceVersion) || saved.sourceVersion!==input.baseVersion+1) {
    throw new Error("Verified source persistence returned an invalid version.");
  }
  report(true);
  return {kind:"saved",sourceVersion:saved.sourceVersion,verification:verifiedReceipt,...(native?{nativeMediaApplied:true as const}:{})};
}
