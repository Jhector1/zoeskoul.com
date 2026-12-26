import {prepareCompatibleProject} from "@zoeskoul/build-preparation";
import {resolveVerificationPolicy} from "./operationVerificationPolicy";
import "server-only";
import {candidateCommitPolicyDigest,candidateCommitRequestDigest,hasRetainableCandidateEvidence,reuseCandidateEvidence,type ZoeCandidateCommitBinding} from "./zoeVerifiedCandidateEvidence";

import { createHash } from "node:crypto";
import { createRegisteredProductionBuildJob, createRegisteredWorkerVerificationJob, BuildPreparationError } from "@zoeskoul/build-preparation";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { classifyTanstackRuntimeHostRecovery, requiresCandidateCommerceVerification, hasCandidateCommerceTransport, requiresDetachedWorkerTransport, parseBrowserFunctionalChecks, type BrowserFunctionalChecks, type ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { RunnerHttpError, type RunnerBuildDiagnostic,type RunnerVerificationDiagnostic } from "@zoeskoul/platform-server/server/runnerClient";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import { executeTrustedProductionBuildAtRunner } from "./buildExecutorValidation";
import { verifyTanstackWorkerBuildReceipt, TanstackWorkerReceiptError } from "./zoeTanstackWorkerReceipt";
import { applyZoeEditsToWorkspace, type ZoeSourceEdit } from "./zoeTargetedSourceEdit";
import { parseBuildWorkspaceMutation, BuildWorkspaceMutationError } from "./buildWorkspaceMutation";
import { managedBinaryCatalogProjectEnabled, managedBinaryCatalogWritesEnabled, managedBinaryWriteLane } from "./managedBinaryPrismaPolicy";
import {generalNativeMediaPlacementEnabled} from "./creditMediaDeploymentPolicy";
import { ManagedBinaryRevisionError } from "./managedBinaryRevision";
import {isPreparationDiagnosticCode,preparationRetryClassification} from "./zoePreparationRecovery";
import {CandidateCommerceAuthorityError} from "../commerce/candidateCommerceAuthorityError";

type Specification = Parameters<typeof createRegisteredProductionBuildJob>[0]["specification"];
type Prepare = typeof createRegisteredProductionBuildJob;

export type TanstackCandidateBuildVerification = Readonly<{
  outcome?:import("@zoeskoul/build-executor-contracts").SourceVerificationOutcome;
  state: "passed" | "failed" | "not-run";
  reason: "runner-passed" | "runner-build-rejected" | "runner-runtime-rejected" | "runner-runtime-unverified" | "preparation-unavailable" |
    "capacity" | "unavailable" | "runner-unauthorized" | "runner-not-found" |
    "runner-timeout" | "runner-service-error" | "runner-transport" |
    "runner-response-mismatch" | "runner-configuration" | "commerce-authority-unavailable";
  sourceVersion: number;
  verificationId: string;
  snapshotSha256: string | null;
  artifactSha256: string | null;
  capacitySource: "local-hourly-limit" | "runner-busy" | "runner-unavailable" | null;
  browser: "not-run" | "smoke-passed" | "smoke-failed";
  runtimeSmoke?: ReturnType<typeof verifyTanstackWorkerBuildReceipt>["runtimeSmoke"];
  buildDiagnostic?: RunnerBuildDiagnostic;
  receiptFailureStage?: string;
  /** Closed diagnostic, no source contents, URLs, private keys or error messages. */
  preparationCode?:string;
  /** Sanitized operator evidence. Never render this object as a customer error. */
  operatorDiagnostic?:RunnerVerificationDiagnostic & Readonly<{operationId?:string}>;
  recovery?:ZoeVerificationRecoveryState;
  /** Server-only durable verification binding; never a browser save authorization. */
  commitBinding?: ZoeCandidateCommitBinding;
  savedArtifactEvidence?: Readonly<{
    artifactBytes: number;
    artifactFiles: number;
    binaryAssets: NonNullable<ReturnType<typeof verifyTanstackWorkerBuildReceipt>["binaryAssets"]>;
  }>;
}>;
export type ZoeVerificationRecoveryState=Readonly<{
  verificationId:string;attempt:number;maxAttempts:number;nextEligibleAt:number|null;deadlineAt:number;
  classification:"recoverable-infrastructure"|"temporary-capacity";
  stage?:"preparation";
  preparationCode?:string;
}>;
export const ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS=3;
export const ZOE_VERIFICATION_RECOVERY_DEADLINE_MS=5*60_000;
export function recoverableVerificationFailure(error:unknown):ZoeVerificationRecoveryState["classification"]|null{
  if(error instanceof RunnerHttpError){
    const diagnostic=error.verificationDiagnostic;
    if(diagnostic?.retryable&&(diagnostic.classification==="recoverable-infrastructure"||diagnostic.classification==="temporary-capacity"))return diagnostic.classification;
    // A correlated Runner diagnostic is authoritative. In particular, never
    // turn an explicitly permanent 5xx policy/assembly rejection into an
    // automatic replay merely because of its HTTP status.
    if(diagnostic)return null;
    if(error.status===429||error.status===503)return "temporary-capacity";
    if(error.status===408||error.status===504||error.status>=500)return "recoverable-infrastructure";
    return null;
  }
  if(error instanceof Error&&(["AbortError","TimeoutError"].includes(error.name)||error.message==="Runner fetch failed for /build/jobs/production-build"))return "recoverable-infrastructure";
  return null;
}
export function zoeVerificationRecoveryDelay(attempt:number,random=Math.random):number{
  if(!Number.isSafeInteger(attempt)||attempt<1||attempt>=ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS)throw Error("Invalid verification recovery attempt.");
  const jitter=Math.floor(Math.max(0,Math.min(0.999999,random()))*250);
  return Math.min(5_000,500*2**(attempt-1)+jitter);
}

function verificationRetryDelay(attempt:number,classification:ZoeVerificationRecoveryState["classification"],random:()=>number,retryAfterMs=0):number{
  return attempt<ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS?Math.max(classification==="temporary-capacity"?60_000*2**(attempt-1):zoeVerificationRecoveryDelay(attempt,random),retryAfterMs):0;
}

/** Exactly the reviewed candidate (never a browser artifact, source digest, or mutable preview). */
export function prepareTanstackWorkerEditCandidate(input: Readonly<{
  workspace: WorkspaceStateV2;
  edits: readonly ZoeSourceEdit[];
  buildProjectId: string;
  specification: Specification;
  sourceVersion: number;
  sourceKind?: "candidate" | "saved";
  requiredPublicAsset?: {path:string;checksum:string};
  requireRuntimeReceipt?: boolean;
}>, prepare: Prepare = createRegisteredWorkerVerificationJob, nativeWorkspace?:WorkspaceStateV2): Readonly<{
  request: ProductionBuildJobRequestV1;
  snapshotSha256: string;
}> {
  if (input.sourceVersion===0 && (input.sourceKind==="saved" || !nativeWorkspace || input.requireRuntimeReceipt!==true)) throw new BuildPreparationError("BUILD_PREPARATION_INVALID","Private initial candidate requires exact prepared source.");
  if (input.sourceKind === "saved" && (!Array.isArray(input.edits) || input.edits.length !== 0)) {
    throw new TypeError("Saved build verification must not include source edits.");
  }
  if(nativeWorkspace && input.sourceKind==="saved")throw new TypeError("Saved verification cannot replace source.");
  // A full verification of a binary replacement binds the server-prepared candidate.
  // The ordinary reviewed text-edit route continues to require nonempty edits.
  const binaryOnly=!!nativeWorkspace&&Array.isArray(input.edits)&&input.edits.length===0&&input.sourceVersion>0&&input.requireRuntimeReceipt===true;
  const workspace = input.sourceKind === "saved" || binaryOnly
    ? parseBuildWorkspaceMutation(input.workspace)
    : applyZoeEditsToWorkspace(input.workspace, input.edits);
  const assembled=nativeWorkspace ? parseBuildWorkspaceMutation(nativeWorkspace) : workspace;
  const compatible=input.sourceKind==="saved"||binaryOnly?assembled:
    prepareCompatibleProject(assembled,input.sourceVersion,input.specification.stackId).workspace;
  const request = prepare({
    workspace:compatible,
    buildProjectId: input.buildProjectId,
    specification: input.specification,
    sourceVersion: input.sourceVersion,
  });
  // The source fingerprint is recomputed from server-owned, sorted executor files.
  // Preserve reviewed candidate fingerprint compatibility; saved verification
  // additionally binds the exact canonical binary handoff.
  const fingerprint = input.sourceKind === "saved" || input.requiredPublicAsset || input.requireRuntimeReceipt ||
    requiresDetachedWorkerTransport(request,input.sourceVersion===0)
    ? {files: request.files, binaryFiles: request.binaryFiles ?? []}
    : request.files;
  const snapshotSha256 = createHash("sha256").update(JSON.stringify(fingerprint), "utf8").digest("hex");
  return {request, snapshotSha256};
}

/** A static replacement is not an application-verification receipt. Only
 * public pass-through files may change, and only to exact previously verified
 * objects. Reuse registered preparation on BOTH revisions. Anything outside
 * this proof goes through the full verifier. */
export async function verifyManagedReplacement(input:Parameters<typeof verifyStaticMediaReplacement>[0],
  runtime:()=>Promise<TanstackCandidateBuildVerification>){
  return verifyStaticMediaReplacement(input)||{kind:"runtime" as const,verification:await runtime()};
}

export function verifyStaticMediaReplacement(input:{
  ownerId:string;workspace:WorkspaceStateV2;next:WorkspaceStateV2;buildProjectId:string;sourceVersion:number;specification:Specification;
  verified:readonly import("./managedBinaryStaging").VerifiedManagedVariantNode[];
}){
  if(!input.verified.length||!Number.isSafeInteger(input.sourceVersion)||input.sourceVersion<1)return false;
  try{
    const params={...input,edits:[],requireRuntimeReceipt:true};
    const before=prepareTanstackWorkerEditCandidate(params,undefined,input.workspace).request;
    const after=prepareTanstackWorkerEditCandidate(params,undefined,input.next).request;
    const policy=resolveVerificationPolicy({...input,boundary:"replacement",before,after});
    return policy.kind==="media-only"?policy:false;
  }catch(error){
    if(error instanceof ManagedBinaryRevisionError&&error.code==="MANAGED_BINARY_INTEGRITY")throw error;
    // Preparation and asset validation failures cannot prove equivalence.
    // The canonical verifier owns classification and recovery in that case.
    return false;
  }
}

/**
 * Isolated compilation is the sole build authority. No write, publish, deploy,
 * preview, AI call, or saved-history mutation occurs here. The caller must
 * perform a separate owner-scoped, baseVersion-CAS transaction AFTER state=passed.
 */
export async function verifyTanstackWorkerEditCandidate(input: Readonly<{
  userId: string;
  buildProjectId: string;
  workspace: WorkspaceStateV2;
  edits: readonly ZoeSourceEdit[];
  specification: Specification;
  sourceVersion: number;
  sourceKind?: "candidate" | "saved";
  verificationId?: string;
  /** Durable server-owned operation correlation; never sent as Runner authority. */
  operationId?:string;
  onProgress?:(progress:import("@zoeskoul/build-executor-contracts").WorkerProgress)=>Promise<void>;
  onRecovery?:(state:ZoeVerificationRecoveryState)=>Promise<void>;
  beforeDispatch?:()=>Promise<void>;
  automaticRecovery?:boolean;
  retainedRecovery?:import("./zoeAgentCheckpointState").ZoeAgentVerificationInterruption;
  requiredPublicAsset?: {path:string;checksum:string};
  requireRuntimeReceipt?: boolean;
  /** Server-owned test plan, only for authorized candidate verification. Never direct browser input. */
  browserChecks?:BrowserFunctionalChecks;
  /** Exact server-prepared native candidate from the reviewed-save pipeline; never HTTP input. */
  nativeCandidateWorkspace?:WorkspaceStateV2;
  /** Private initial preparation; only the admitted server execution supplies this. */
  prepareInitialWorkspace?:(workspace:WorkspaceStateV2)=>Promise<WorkspaceStateV2>;
  preparedInitialWorkspace?:WorkspaceStateV2;
  /** Only decrypted, owner-scoped checkpoint evidence may be supplied here. */
  retainedVerification?:TanstackCandidateBuildVerification;
  /** Server-only dependency injection for executable tests, never HTTP input. */
  dependencies?: Readonly<{
    limit: typeof rateLimit;
    actorKey: typeof requireRunnerActorKey;
    build: typeof executeTrustedProductionBuildAtRunner;
    prepare: Prepare;
    sleep?:(ms:number)=>Promise<void>;
    random?:()=>number;
    now?:()=>number;
  }>;
}>): Promise<TanstackCandidateBuildVerification> {
  const verificationId = input.verificationId ?? crypto.randomUUID();
  const response = (state: TanstackCandidateBuildVerification["state"],
    reason: TanstackCandidateBuildVerification["reason"],
    snapshotSha256: string | null = null,
    artifactSha256: string | null = null,
    capacitySource: TanstackCandidateBuildVerification["capacitySource"] = null): TanstackCandidateBuildVerification => ({
      outcome:state==="passed"?"verified":"verification-blocked",state, reason, verificationId, sourceVersion: input.sourceVersion,
      snapshotSha256, artifactSha256, capacitySource, browser:"not-run",
    });
  const deps = input.dependencies ?? {
    limit: rateLimit,
    actorKey: requireRunnerActorKey,
    build: executeTrustedProductionBuildAtRunner,
    prepare: createRegisteredWorkerVerificationJob,
  };
  let candidate: ReturnType<typeof prepareTanstackWorkerEditCandidate>;
  let nativeWorkspace=input.nativeCandidateWorkspace;
  let preparationRecovery:ZoeVerificationRecoveryState|undefined;
  const preparationFailure=(code:string):TanstackCandidateBuildVerification=>({...response("not-run","preparation-unavailable"),preparationCode:code,...(preparationRecovery?{recovery:preparationRecovery}:{})});
  const now=input.dependencies?.now??Date.now,sleep=input.dependencies?.sleep??((ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))),random=input.dependencies?.random??Math.random;
  const prior=input.retainedRecovery?.recoveryStage==="preparation"?undefined:input.retainedRecovery;
  const retainedDispatch=prior?.verificationId===verificationId&&prior.attempt!==undefined&&prior.deadlineAt!==undefined&&prior.maxAttempts===ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS&&prior.nextEligibleAt!==undefined?prior:undefined;
  const pending=retainedDispatch?.nextEligibleAt!=null?retainedDispatch:undefined;
  // A restarted worker must carry the exhausted budget back to the checkpoint.
  // Otherwise the next recovery can interpret the missing evidence as a new
  // retry window. Do not consume another rate-limit slot for expired work.
  if(retainedDispatch&&((input.automaticRecovery&&retainedDispatch.nextEligibleAt===null)||
      (pending&&(pending.attempt!>=ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS||Math.max(now(),pending.nextEligibleAt!)>=pending.deadlineAt!)))){
    const recovery:ZoeVerificationRecoveryState={verificationId,attempt:retainedDispatch.attempt!,maxAttempts:ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS,nextEligibleAt:null,deadlineAt:retainedDispatch.deadlineAt!,classification:retainedDispatch.reason==="capacity"?"temporary-capacity":"recoverable-infrastructure"};
    if(retainedDispatch.nextEligibleAt!==null){await input.beforeDispatch?.();await input.onRecovery?.(recovery);}
    return {...response("not-run",retainedDispatch.reason),recovery};
  }
  const priorPreparation=input.retainedRecovery?.verificationId===verificationId&&input.retainedRecovery.recoveryStage==="preparation"?input.retainedRecovery:undefined;
  let browserChecks:BrowserFunctionalChecks|undefined;
  if(input.browserChecks!==undefined){
    try{browserChecks=parseBrowserFunctionalChecks(input.browserChecks);}catch{return preparationFailure("BUILD_BROWSER_PLAN_INVALID");}
  }
  // Preparation is read-only and replayable before Runner dispatch. Persist
  // its own bounded retry stage in the same checkpoint, without consuming a
  // model ordinal, starting generation, or changing the candidate identity.
  const retainedClassification=preparationRetryClassification(priorPreparation?.preparationCode);
  const retained=priorPreparation&&retainedClassification&&priorPreparation.attempt!==undefined&&priorPreparation.deadlineAt!==undefined&&priorPreparation.maxAttempts===ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS&&priorPreparation.nextEligibleAt!==undefined?priorPreparation:undefined;
  const exhausted=async()=>{
    if(retained&&retainedClassification){
      preparationRecovery={verificationId,attempt:retained.attempt!,maxAttempts:ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS,nextEligibleAt:null,deadlineAt:retained.deadlineAt!,classification:retainedClassification,stage:"preparation",preparationCode:retained.preparationCode};
      await input.onRecovery?.(preparationRecovery);
    }
    return preparationFailure(retained?.preparationCode??"MANAGED_NATIVE_READ_TEMPORARY");
  };
  if(input.automaticRecovery&&retained?.nextEligibleAt===null)return exhausted();
  const pendingPreparation=retained?.nextEligibleAt!=null?retained:undefined;
  let preparationDeadline=pendingPreparation?.deadlineAt;
  if(pendingPreparation){
    const delay=Math.max(0,pendingPreparation.nextEligibleAt!-now());
    if(now()+delay>=pendingPreparation.deadlineAt!||pendingPreparation.attempt!>=ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS)return exhausted();
    await sleep(delay);
    if(now()>=pendingPreparation.deadlineAt!)return exhausted();
  }
  for(let attempt=(pendingPreparation?.attempt??0)+1;;attempt++){
  // On recovery revalidate authority before reading private variants.
  if(attempt>1||pendingPreparation)await input.beforeDispatch?.();
  nativeWorkspace=input.nativeCandidateWorkspace;
  try {
    const generalMedia=generalNativeMediaPlacementEnabled(input.buildProjectId);
    if(nativeWorkspace&&!generalMedia&&(!managedBinaryCatalogWritesEnabled({ownerId:input.userId,buildProjectId:input.buildProjectId})||managedBinaryWriteLane(input.buildProjectId)!=="general"))
      return preparationFailure("MANAGED_NATIVE_SCOPE_REFUSED");
    if(input.sourceKind!=="saved"&&!nativeWorkspace&&!input.preparedInitialWorkspace&&(generalMedia||managedBinaryCatalogProjectEnabled(input.buildProjectId))){
      const {prepareOwnedNativeMediaPlacement}=await import("./zoeMediaPlacementServer");
      const native=await prepareOwnedNativeMediaPlacement({userId:input.userId,buildProjectId:input.buildProjectId,
        workspace:applyZoeEditsToWorkspace(input.workspace,input.edits)});
      nativeWorkspace=native?.workspace;
    }
    let prepared= nativeWorkspace;
    if(input.sourceVersion===0){
      if(input.sourceKind==="saved"||(!input.prepareInitialWorkspace&&!input.preparedInitialWorkspace)||input.requireRuntimeReceipt!==true)
        return preparationFailure("BUILD_INITIAL_PREPARATION_REFUSED");
      prepared=input.preparedInitialWorkspace??await input.prepareInitialWorkspace!(nativeWorkspace??applyZoeEditsToWorkspace(input.workspace,input.edits));
    }
    candidate = prepareTanstackWorkerEditCandidate(nativeWorkspace||browserChecks?{...input,requireRuntimeReceipt:true}:input, deps.prepare,prepared);
    if(browserChecks)candidate={...candidate,request:{...candidate.request,browserChecks}};
    break;
  } catch (error) {
    if(error instanceof Error&&error.message==="RESOURCE_DATABASE_MEASUREMENT_UNAVAILABLE")error=new ManagedBinaryRevisionError("RESOURCE_STORAGE_MEASUREMENT_REQUIRED");
    if(error instanceof Error&&["RESOURCE_STORAGE_MEASUREMENT_REQUIRED","RESOURCE_STORAGE_CAPACITY_REQUIRED","RESOURCE_STALE_MEASUREMENT"].includes(error.message))
      error=new ManagedBinaryRevisionError(error.message);
    if(!(error instanceof BuildPreparationError||error instanceof ManagedBinaryRevisionError||error instanceof BuildWorkspaceMutationError))throw error;
    const code=isPreparationDiagnosticCode(error.code)?error.code:"BUILD_PREPARATION_INVALID";
    const classification=preparationRetryClassification(code);
    if(!classification){preparationRecovery=undefined;return preparationFailure(code);}
    const current=now();preparationDeadline??=current+ZOE_VERIFICATION_RECOVERY_DEADLINE_MS;
    const delay=verificationRetryDelay(attempt,classification,random);
    const canRetry=attempt<ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS&&current+delay<preparationDeadline;
    preparationRecovery={verificationId,attempt,maxAttempts:ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS,nextEligibleAt:canRetry?current+delay:null,deadlineAt:preparationDeadline,classification,stage:"preparation",preparationCode:code};
    await input.onRecovery?.(preparationRecovery);
    if(!canRetry)return preparationFailure(code);
    await sleep(delay);
  }
  }
  const { request, snapshotSha256 } = candidate;
  const policy=resolveVerificationPolicy({boundary:input.retainedRecovery||input.retainedVerification||input.sourceKind==="saved"?"recovery":"candidate",sourceVersion:request.sourceVersion,files:request.files});
  if(policy.kind!=="runtime")throw Error("CANDIDATE_POLICY_INVALID");
  let recovery:ZoeVerificationRecoveryState|undefined;
  let authorityFailure: {error:unknown}|undefined;
  const authorize=async(callback:(()=>Promise<void>)|undefined)=>{
    try{await callback?.();}catch(error){authorityFailure={error};throw error;}
  };
  const commitScope={ownerId:input.userId,projectId:input.buildProjectId,sourceVersion:input.sourceVersion,
    requestSha256:candidateCommitRequestDigest({request,specification:input.specification,
      ...(input.requiredPublicAsset?{requiredPublicAsset:{path:input.requiredPublicAsset.path,checksum:input.requiredPublicAsset.checksum}}:{})}),policySha256:candidateCommitPolicyDigest(!!nativeWorkspace,policy.requireRuntimeReceipt),
    snapshotSha256:createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]}),"utf8").digest("hex")};
  const commerceCandidate=requiresCandidateCommerceVerification(request.files,input.specification.requirements?.commerce===true);
  if(commerceCandidate&&!hasCandidateCommerceTransport(request.files))return {...response("not-run","preparation-unavailable",snapshotSha256),preparationCode:"BUILD_COMMERCE_TRANSPORT_MISSING"};
  const advisory=(smoke:TanstackCandidateBuildVerification["runtimeSmoke"])=>!!smoke&&input.sourceKind!=="saved"&&
    resolveVerificationPolicy({boundary:"browser-quality",request,before:input.workspace,smoke,
      commerce:commerceCandidate,database:input.specification.requirements?.database===true,requiredPath:input.requiredPublicAsset?.path}).kind==="advisory";
  if(input.sourceKind!=="saved" && input.retainedVerification){
    const reused=reuseCandidateEvidence(input.retainedVerification,{...commitScope,verificationId,now:Date.now()});
    const retainedFunctional=reused?.runtimeSmoke?.state==="passed"?reused.runtimeSmoke.functionalVerification:undefined;
    const exactFunctional=browserChecks?!!retainedFunctional && retainedFunctional.planSha256===candidateCommitRequestDigest(browserChecks) && retainedFunctional.stepsPassed===browserChecks.length:retainedFunctional===undefined;
    if(reused && exactFunctional && reused.commitBinding && (reused.outcome!=="saved-with-warnings"||advisory(reused.runtimeSmoke))){
      const evidence=reused.commitBinding.commerce;
      // Commerce observations are deliberately short-lived. The same encrypted
      // checkpoint receipt can authorize immediate reviewed save, but only with
      // a fresh control-plane binding check. Older evidence needs fresh verification.
      let current=!commerceCandidate && evidence===undefined;
      if(commerceCandidate && evidence && Date.now()-reused.commitBinding.verifiedAt<=120_000){
        try{
          const actorKey=await deps.actorKey(input.userId);
          current=await (await import("../commerce/candidateCommerceAuthority")).candidateCommerceEvidenceCurrent({actorKey,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,verificationId,snapshotSha256:commitScope.snapshotSha256},input.userId,evidence,input.specification.requirements?.commerce===true);
        }catch{current=false;}
      }
      if(current){await input.beforeDispatch?.();if(process.env.NODE_ENV==="development")console.info("[ZOE-VERIFIED-CANDIDATE]",{outcome:"reused",verificationId,originVerificationId:reused.commitBinding.originVerificationId,commerce:commerceCandidate});return reused;}
    }
  }
  const limited = await deps.limit(
    `zoebuild-tanstack-edit-build:${input.userId}:${input.buildProjectId}`,
    {bucket:"zoebuild-tanstack-edit-build",limit:8,window:"1 h"},
  ).catch(() => null);
  if (!limited || !limited.ok) {
    const denied=limited?response("not-run", "capacity", snapshotSha256, null, "local-hourly-limit"):response("not-run", "unavailable", snapshotSha256);
    if(!pending)return denied;
    // Local admission did not dispatch another build. Do not discard the
    // existing attempt fence, or let the next reconstruction start a new window.
    const recovery:ZoeVerificationRecoveryState={verificationId,attempt:pending.attempt!,maxAttempts:ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS,nextEligibleAt:null,deadlineAt:pending.deadlineAt!,classification:"temporary-capacity"};
    await input.beforeDispatch?.();await input.onRecovery?.(recovery);
    return {...denied,recovery};
  }
  try {
    const actorKey = await deps.actorKey(input.userId);
    // The same verified UUID now correlates the control-plane transport.
    const dispatchOnce=()=>deps.build({actorKey,request,
      ...(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(verificationId)?{requestId:verificationId}:{}),
      ...(input.onProgress?{onProgress:input.onProgress}:{})});
    // Start the recovery window on the first failure, not the initial build.
    // An otherwise healthy build can legitimately take more than two minutes.
    let deadlineAt=pending?.deadlineAt;
    const validateReceipt=(execution:unknown)=>verifyTanstackWorkerBuildReceipt({request, execution,
      inspectBinaryAssets: input.sourceKind === "saved" || !!input.requiredPublicAsset, requirePublicBinaryAssets:policy.requirePublicBinaryAssets, requireRuntimeReceipt:policy.requireRuntimeReceipt,
      requireBrowserReceipt:true,
      requiredPublicAsset:input.requiredPublicAsset,
      requireDetachedSnapshot:requiresDetachedWorkerTransport(request,input.sourceVersion===0)});
    type DispatchResult={execution:unknown;receipt:ReturnType<typeof validateReceipt>};
    const dispatch=async():Promise<DispatchResult>=>{
      let lastBrowserFailure:DispatchResult|undefined;
      if(pending){
        const delay=Math.max(0,pending.nextEligibleAt!-now());
        if(now()+delay>=pending.deadlineAt!||pending.attempt!>=ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS){
          recovery={verificationId,attempt:pending.attempt!,maxAttempts:ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS,nextEligibleAt:null,deadlineAt:pending.deadlineAt!,classification:pending.reason==="capacity"?"temporary-capacity":"recoverable-infrastructure"};
          await authorize(input.onRecovery?()=>input.onRecovery!(recovery!):undefined);
          if(recovery.classification==="recoverable-infrastructure")throw new Error("Runner fetch failed for /build/jobs/production-build");
          throw new RunnerHttpError(503,"Verification recovery deadline reached.");
        }
        await sleep(delay);
      }
      for(let attempt=(pending?.attempt??0)+1;attempt<=ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS;attempt++){
        if(deadlineAt!==undefined&&now()>=deadlineAt){
          // The clock can advance past the deadline during sleep (or authority
          // preparation). Persist exhaustion even without a browser receipt.
          recovery=recovery?{...recovery,nextEligibleAt:null}:pending?{verificationId,attempt:pending.attempt!,maxAttempts:ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS,nextEligibleAt:null,deadlineAt:pending.deadlineAt!,classification:pending.reason==="capacity"?"temporary-capacity":"recoverable-infrastructure"}:undefined;
          if(recovery)await authorize(input.onRecovery?()=>input.onRecovery!(recovery!):undefined);
          if(lastBrowserFailure)return lastBrowserFailure;
          if(recovery?.classification==="recoverable-infrastructure")throw new Error("Runner fetch failed for /build/jobs/production-build");
          throw new RunnerHttpError(503,"Verification recovery deadline reached.");
        }
        await authorize(input.beforeDispatch);
        let classification:ZoeVerificationRecoveryState["classification"]|null=null,transportFailure:unknown;
        let browserFailure:DispatchResult|undefined;
        try {
          const execution=await dispatchOnce(),receipt=validateReceipt(execution);
          // Never retry an untrusted/mismatched receipt, or an actual app or
          // policy failure. Saved-source inspection still reports one result.
          classification=input.sourceKind!=="saved"&&!advisory(receipt.runtimeSmoke)?classifyTanstackRuntimeHostRecovery(receipt.runtimeSmoke):null;
          if(!classification)return {execution,receipt};
          browserFailure={execution,receipt};lastBrowserFailure=browserFailure;
        }catch(error){
          classification=recoverableVerificationFailure(error);
          if(!classification)throw error;
          transportFailure=error;
        }
        const current=now();deadlineAt??=current+ZOE_VERIFICATION_RECOVERY_DEADLINE_MS;
        const delay=verificationRetryDelay(attempt,classification,random,browserFailure?15_000*2**(attempt-1):transportFailure instanceof RunnerHttpError?transportFailure.retryAfterMs??0:0);
        const canRetry=attempt<ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS&&current+delay<deadlineAt;
        recovery={verificationId,attempt,maxAttempts:ZOE_VERIFICATION_RECOVERY_MAX_ATTEMPTS,nextEligibleAt:canRetry?Math.min(deadlineAt,current+delay):null,deadlineAt,classification};
        await authorize(input.onRecovery?()=>input.onRecovery!(recovery!):undefined);
        if(!canRetry){if(browserFailure)return browserFailure;throw transportFailure;}
        await sleep(delay);
      }
      throw Error("Verification recovery exhausted.");
    };
    // Credential preparation is a provider operation: check the durable execution fence first.
    if(commerceCandidate)await authorize(input.beforeDispatch);
    const authorized=commerceCandidate
      ? await (await import("../commerce/candidateCommerceAuthority")).withCandidateCommerceGrant({actorKey,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,verificationId,snapshotSha256:commitScope.snapshotSha256},input.userId,dispatch,{requireProducts:input.specification.requirements?.commerce===true})
      : null;
    const {execution,receipt}=authorized?authorized.result:await dispatch();
    const runtimeSmoke=receipt.runtimeSmoke;
    // A stale Runner or an empty browser receipt cannot promote a commerce
    // candidate without independently observed authorized control-plane reads. A commerce-required
    // proposal must exercise product reads, not only collection/CMS metadata.
    if(commerceCandidate&&runtimeSmoke?.state==="passed"&&(!authorized||authorized.successfulReads<1||!authorized.commerceEvidence))
      return response("not-run","runner-runtime-unverified",snapshotSha256,receipt.artifactSha256);
    const runtimeSnapshot=runtimeSmoke ? createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles ?? []}),"utf8").digest("hex") : snapshotSha256;
    // Preserve the artifact digest for diagnosis. Only a source edit with
    // complete mandatory evidence can receive a quality warning.
    const browser = runtimeSmoke?.state==="passed" && runtimeSmoke.browserSmoke==="passed" ? "smoke-passed" as const :
      runtimeSmoke?.state==="failed" && runtimeSmoke.stage==="browser" && (runtimeSmoke.browserDiagnostic==="BROWSER_PAGE_EXCEPTION" || runtimeSmoke.browserDiagnostic==="BROWSER_HYDRATION_MISMATCH") ? "smoke-failed" as const : "not-run" as const;
    const warning=advisory(runtimeSmoke);
    if(runtimeSmoke?.state==="failed"&&!warning) {
      const repairable=(runtimeSmoke.stage==="ssr" && runtimeSmoke.homeStatus===500) || browser==="smoke-failed";
      return {...response(repairable?"failed":"not-run",repairable?"runner-runtime-rejected":"runner-runtime-unverified",
        runtimeSnapshot,receipt.artifactSha256),runtimeSmoke,browser,...(recovery?{recovery}:{})};
    }
    const verified = {...response("passed", "runner-passed", runtimeSnapshot, receipt.artifactSha256),browser,
      ...(warning?{outcome:"saved-with-warnings" as const,browser:"smoke-failed" as const}:{}),
      ...(runtimeSmoke ? {runtimeSmoke} : {})};
    const retained:TanstackCandidateBuildVerification={...verified,commitBinding:{format:1,ownerId:commitScope.ownerId,projectId:commitScope.projectId,
      requestSha256:commitScope.requestSha256,policySha256:commitScope.policySha256,verifiedAt:Date.now(),originVerificationId:verificationId,
      ...(authorized?.commerceEvidence?{commerce:authorized.commerceEvidence}:{})}};
    return input.sourceKind === "saved" ? {...verified, savedArtifactEvidence: {
      artifactBytes: receipt.artifactBytes, artifactFiles: receipt.artifactFiles,
      binaryAssets: receipt.binaryAssets ?? [],
    }} : hasRetainableCandidateEvidence(retained) ? retained : verified;
  } catch (error) {
    if(authorityFailure)throw (authorityFailure as {error:unknown}).error;
    if(error instanceof CandidateCommerceAuthorityError){
      console.info("[ZOE-CANDIDATE-COMMERCE-DENIED]",JSON.stringify({verificationId,stage:error.stage}));
      return {...response("not-run","commerce-authority-unavailable",snapshotSha256),receiptFailureStage:error.stage};
    }
    if (error instanceof TanstackWorkerReceiptError) {
      return {...response("not-run", "runner-response-mismatch", snapshotSha256),
        receiptFailureStage: error.stage};
    }
    if (error instanceof RunnerHttpError) {
      const status = error.status;
      const operatorDiagnostic=error.verificationDiagnostic?{operatorDiagnostic:{...error.verificationDiagnostic,...(input.operationId?{operationId:input.operationId}:{})}}:{};
      const recoveryEvidence=recovery?{recovery}:{};
      if ([400, 422].includes(status)) {
        // Local operational evidence only; never log raw Runner messages,
        // generated content, binary payloads, URLs or credentials.
        if (process.env.NODE_ENV === "development") {
          const d=error.buildDiagnostic;
          console.info("[ZOE-CANDIDATE-BUILD-REJECTION]",JSON.stringify({
            verificationId,sourceVersion:input.sourceVersion,status,
            runnerCode:typeof error.code==="string" && /^[A-Z][A-Z0-9_]{2,96}$/.test(error.code)?error.code:null,
            detachedRequired:requiresDetachedWorkerTransport(request,input.sourceVersion===0),
            sourceFiles:request.files.length,binaryFiles:request.binaryFiles?.length??0,
            diagnostic:d?{stage:d.stage,category:d.category,exitCode:d.exitCode,
              oomKilled:d.oomKilled,timedOut:d.timedOut,logProbe:d.logProbe,
              compilerDiagnosticCount:d.compilerDiagnostics.length,
              ...(d.buildFeedback?{buildFeedback:{tool:d.buildFeedback.tool,issues:d.buildFeedback.issues.map(({code,path,line,column})=>({code,path,line,column}))}}:{}),
              compilerDiagnostics:d.compilerDiagnostics.map(item=>({code:item.code,
                path:item.path && /^[A-Za-z0-9_./@$()+ -]{1,240}$/.test(item.path) &&
                  !item.path.startsWith("/") && !item.path.split("/").includes("..") &&
                  request.files.some(file=>file.path===item.path)?item.path:null,
                line:item.line,column:item.column}))}:null,
          }));
        }
        return {...response("failed", "runner-build-rejected", snapshotSha256),...operatorDiagnostic,...recoveryEvidence,
          ...(error.buildDiagnostic ? {buildDiagnostic:error.buildDiagnostic} : {})};
      }
      if ([401, 403].includes(status)) return {...response("not-run", "runner-unauthorized", snapshotSha256),...operatorDiagnostic,...recoveryEvidence};
      if ([404, 405].includes(status)) return {...response("not-run", "runner-not-found", snapshotSha256),...operatorDiagnostic,...recoveryEvidence};
      if ([408, 504].includes(status)) return {...response("not-run", "runner-timeout", snapshotSha256),
        ...operatorDiagnostic,...recoveryEvidence,
        ...(error.buildDiagnostic ? {buildDiagnostic:error.buildDiagnostic} : {})};
      if (status === 429) return {...response("not-run", "capacity", snapshotSha256, null, "runner-busy"),...operatorDiagnostic,...recoveryEvidence};
      if (status === 503) return {...response("not-run", "capacity", snapshotSha256, null, "runner-unavailable"),...operatorDiagnostic,...recoveryEvidence};
      if (status >= 500) return {...response("not-run", "runner-service-error", snapshotSha256),
        ...operatorDiagnostic,...recoveryEvidence,
        ...(error.buildDiagnostic ? {buildDiagnostic:error.buildDiagnostic} : {})};
      return {...response("not-run", "unavailable", snapshotSha256),...operatorDiagnostic,...recoveryEvidence};
    }
    const recoveryEvidence=recovery?{recovery}:{};
    if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name))
      return {...response("not-run", "runner-timeout", snapshotSha256),...recoveryEvidence};
    if (error instanceof Error && (error.message === "Missing RUNNER_BASE_URL" ||
      error.message.startsWith("RUNNER_BASE_URL must start with http")))
      return {...response("not-run", "runner-configuration", snapshotSha256),...recoveryEvidence};
    return {...response("not-run", "runner-transport", snapshotSha256),...recoveryEvidence};
  }
}
