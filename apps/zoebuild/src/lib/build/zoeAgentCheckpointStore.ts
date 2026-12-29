import {isSourceSaveWarning,sourceOnlyCheckpointAllowed} from "./zoeSourceSaveWarning";
import {isDeepStrictEqual} from "node:util";
import {requireRetainedStorageCapacity} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {isSimpleFrontendRequest,hasFrontendOnlyBase,prepareFrontendVerificationRecovery} from "./zoeFrontendRecoveryPolicy";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {hasDatabaseSchemaCompletion,readDatabaseSchemaCompletion} from "./zoeDatabaseSchemaCompletion";
import {obsoleteCompatibilityResult,matchesCompatibilityRevision,prepareStandaloneVerificationRecovery,verificationRetryDraftDigest} from "./zoeVerificationRetryPolicy";
import {assertSavedRepairCheckpoint} from "./zoeSavedRepairScope";
import {assertDurablePlacementDraft,placementCheckpointRequestParts} from "./zoeDurableMediaPlacement";
import {pendingShopifyContentApproval,SHOPIFY_APPROVAL_ACTION} from "./zoeShopifyApproval";
import {readStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {reopenStandaloneCompilerPreflight,finalizeStandaloneCompilerRepair,finalizeStandaloneRepair,type StandaloneFullCompilerLocation} from "./zoeStandaloneCompilerPreflight";
import {reopenStandaloneBrowserRepair,type StandaloneBrowserRepairEvidence} from "./zoeStandaloneBrowserRepair";
import {canonicalAgentBrowserChecks,exactFunctionalPass,validBrowserPlanCorrections,agentReverificationState,agentStalledFinalizationState} from "./zoeAgentFunctionalVerification";
import {candidateCommitRequestDigest,hasRetainableCandidateEvidence} from "./zoeVerifiedCandidateEvidence";
import {agentImageObservation,agentImageDeclinedObservation,isAgentImageDeclineReason,isZoeAgentImageIntent} from "./zoeAgentMediaIntent";
import {isTanstackWorkerBrowserDiagnostic} from "@zoeskoul/build-executor-contracts";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import {recordUncertainAiCreditChargeInTransaction} from "@zoeskoul/platform-server/ai-credits/reconciliation";
import { aiCreditResultKeyring, type AiCreditResultKeyId, type AiCreditResultKeyring } from "./aiCreditResultCrypto";
import {isZoeStandaloneDependencyPreparation,type ZoeStandaloneDependencyPreparation,isZoeAgentVerificationInterruption,canUpgradeZoeAgentExistingMedia,upgradeZoeAgentExistingMediaState,type ZoeAgentCheckpointDraft,type ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {generationReservationKey} from "./generationFundingIdentity";
import { ZOE_AGENT_MAX_NEXT_STEP } from "./zoeAgentStepBudget";
import {ZOE_EDIT_REQUEST_MAX_BYTES} from "./zoeSourceEditLimits";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
import {prepareStandaloneProviderRecovery,type StandaloneProviderRecovery} from "./zoeStandaloneProviderRecovery";

// Resource bound on encrypted checkpoint storage, not a model or edit limit.
// The canonical verified source writer still owns workspace limits.
const MAX_CHECKPOINT_BYTES = 16 * 1024 * 1024;

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
type Scope = Readonly<{userId:string;buildProjectId:string;operationId:string;sourceVersion:number;requestSha256:string}>;
type Sealed = Readonly<{keyId:string;nonce:string;tag:string;ciphertext:string;contentSha256:string}>;
type Stored = Scope & Sealed & Readonly<{nextStep:number;phase:string;stagedFileCount:number}>;
const checkpointKeyring = () => aiCreditResultKeyring({v1:process.env.ZOEBUILD_AI_RESULT_KEY_V1,
  v2:process.env.ZOEBUILD_AI_RESULT_KEY_V2,v3:process.env.ZOEBUILD_AI_RESULT_KEY_V3,
  activeKeyId:process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID});
export class ZoeAgentCheckpointError extends Error {
  constructor(readonly code: "AGENT_CHECKPOINT_INVALID" | "AGENT_CHECKPOINT_CONFLICT" | "AGENT_CHECKPOINT_UNAVAILABLE" | "AGENT_CHECKPOINT_MEDIA_UPGRADE_CONFLICT" | "AGENT_CHECKPOINT_MEDIA_UPGRADE_RESERVED") {
    super(code); this.name="ZoeAgentCheckpointError";
  }
}
function assertScope(scope:Scope) {
  if (!scope.userId || scope.userId.length>128 || !/^[a-zA-Z0-9_-]{1,48}$/.test(scope.buildProjectId) ||
      !scope.operationId.startsWith(`zb:edit:${scope.buildProjectId}:`) || scope.operationId.length>100 ||
      !Number.isSafeInteger(scope.sourceVersion) || scope.sourceVersion<0 || !/^[a-f0-9]{64}$/.test(scope.requestSha256))
    throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
}
function assertState(state:ZoeAgentCheckpointState) {
  const schemaCompletion=state&&Array.isArray(state.observations)&&Array.isArray(state.stagedEdits)?readDatabaseSchemaCompletion(state):null;
  if (!state || !Number.isSafeInteger(state.nextStep) || state.nextStep<0 || state.nextStep>ZOE_AGENT_MAX_NEXT_STEP ||
      !["working","media-pending","verification-pending","proposal-ready"].includes(state.phase) || !Array.isArray(state.stagedEdits) ||
      !Array.isArray(state.fullyReadPaths) || !Array.isArray(state.inspected) || !Array.isArray(state.observations) ||
      (state.functionalVerification!==undefined && state.functionalVerification!==true) ||
      (state.publicProgress!==undefined && state.publicProgress!==true) ||
      (hasDatabaseSchemaCompletion(state.observations)&&!schemaCompletion) ||
      (state.shopifyDiscoveryBinding!==undefined && (state.sourceScope!==undefined || typeof state.shopifyDiscoveryBinding!=="string" || !/^[a-f0-9]{64}$/.test(state.shopifyDiscoveryBinding))) ||
      (state.databaseSchemaBinding!==undefined && (state.sourceScope!==undefined || typeof state.databaseSchemaBinding!=="string" || !/^[a-f0-9]{64}$/.test(state.databaseSchemaBinding))) ||
      (state.shopifyApproval!==undefined && (state.shopifyApproval!==true || !state.shopifyDiscoveryBinding)) ||
      (state.shopifyMediaApproval!==undefined && (state.shopifyMediaApproval!==true || state.shopifyApproval!==true)) ||
      (state.observations.at(-1)?.action===SHOPIFY_APPROVAL_ACTION && !pendingShopifyContentApproval(state)) ||
      ("nativeDataAgent" in state) ||
      (state.sourceScope!==undefined && (state.sourceScope!=="standalone-draft" || state.phase!=="working" || state.verifiedCandidate!==undefined || state.functionalVerification!==undefined || state.mediaReuse!==undefined || state.proposalSummary!==undefined)) ||
      (state.standaloneFunctionalTesting!==undefined && (state.sourceScope!=="standalone-draft" || state.standaloneFunctionalTesting!==false)) ||
      (state.standaloneCompilerContextUserBytes!==undefined && (state.sourceScope!=="standalone-draft" || !Number.isSafeInteger(state.standaloneCompilerContextUserBytes) || state.standaloneCompilerContextUserBytes<1 || state.standaloneCompilerContextUserBytes>ZOE_EDIT_REQUEST_MAX_BYTES)) ||
      (state.browserChecks!==undefined && (state.functionalVerification!==true || !canonicalAgentBrowserChecks(state.browserChecks))) ||
      (state.browserPlanCorrections!==undefined && (!state.browserChecks || !validBrowserPlanCorrections(state.browserPlanCorrections,state.browserChecks))) ||
      (state.functionalVerification===true && !schemaCompletion && (state.phase==="proposal-ready" || (state.phase==="verification-pending" && state.verificationPurpose!=="intermediate")) && !state.browserChecks) ||
      (state.functionalVerification===true && !schemaCompletion && state.phase==="proposal-ready" && (!state.verifiedCandidate || !state.browserChecks || !exactFunctionalPass(state.verifiedCandidate,state.browserChecks))) ||
      (state.mediaReuse!==undefined && state.mediaReuse!==true) ||
      (state.mediaOptimization!==undefined && (state.mediaOptimization!==true || state.mediaReuse!==true || state.mediaGeneration!==undefined)) ||
      (state.mediaGeneration!==undefined && (state.mediaGeneration!==true || state.mediaReuse!==true)) ||
      (state.optionalImageGeneration!==undefined && (state.optionalImageGeneration!==true || state.mediaGeneration!==true)) ||
      ((state.phase==="media-pending")!==(state.pendingImage!==undefined)) ||
      (state.pendingImage!==undefined && (state.nextStep===0 || state.mediaGeneration!==true || state.proposalSummary!==undefined || !isZoeAgentImageIntent(state.pendingImage))) ||
      !Number.isSafeInteger(state.responseCorrections) || state.responseCorrections<0 ||
      ((state.phase==="verification-pending" || state.phase==="proposal-ready") && (state.nextStep===0 || typeof state.proposalSummary!=="string")) ||
      (state.phase==="verification-pending" && state.stagedEdits.length===0) ||
      (state.sourceSaveWarning!==undefined && (state.phase!=="proposal-ready"||!state.stagedEdits.length||!isSourceSaveWarning(state.sourceSaveWarning)||!sourceOnlyCheckpointAllowed(state))) ||
      (state.verifiedCandidate!==undefined && (state.phase!=="proposal-ready" || !state.stagedEdits.length || !hasRetainableCandidateEvidence(state.verifiedCandidate))) ||
      (state.verificationPurpose!==undefined && (state.verificationPurpose!=="intermediate" || state.phase!=="verification-pending")) ||
      (state.verificationInterruption!==undefined && (state.phase!=="verification-pending" || !isZoeAgentVerificationInterruption(state.verificationInterruption))) ||
      (state.verificationPause!==undefined && (state.phase!=="verification-pending" ||
        !isTanstackWorkerBrowserDiagnostic(state.verificationPause) || (["BROWSER_PAGE_EXCEPTION","BROWSER_HYDRATION_MISMATCH"].includes(state.verificationPause as string)))) ||
      state.stagedEdits.some(edit=>!edit || typeof edit.path!=="string" || typeof edit.content!=="string" || typeof edit.create!=="boolean"))
    throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
  try{readStandaloneDraftVerificationPlan(state);}catch{throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");}
  if(state.standaloneDependencyPreparation!==undefined){
    const p=state.standaloneDependencyPreparation,last=state.observations.at(-1);
    const completion=last?.response as {state?:unknown;summary?:unknown;stagedFileCount?:unknown}|undefined;
    if(state.sourceScope!=="standalone-draft"||state.phase!=="working"||!isZoeStandaloneDependencyPreparation(p)||!state.stagedEdits.length||
      last?.action!=="standalone-draft-prepared"||last.arguments.draftSha256!==p.draftSha256||
      p.draftSha256!==candidateCommitRequestDigest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)))||
      completion?.state!=="unverified-draft"||typeof completion.summary!=="string"||completion.stagedFileCount!==state.stagedEdits.length)
      throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
  }
}
function assertReceiptScope(scope:Scope,state:ZoeAgentCheckpointState){
  if(state.optionalImageGeneration&&scope.sourceVersion!==0)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
  const proof=state.verifiedCandidate;
  if(proof && (proof.sourceVersion!==scope.sourceVersion || proof.commitBinding?.ownerId!==scope.userId || proof.commitBinding?.projectId!==scope.buildProjectId))
    throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
}
function deriveKey(key:Buffer):Buffer {
  // Reuse the existing managed keyring, not its result encryption key directly.
  return createHmac("sha256",key).update("zoebuild:private-agent-checkpoint:v1").digest();
}
function checkpointRequestParts(draft:Pick<ZoeAgentCheckpointDraft,"userRequest"|"conversation"|"requestedPage"|"placementReceipt"|"savedRepair">):unknown[]{
  const parts=placementCheckpointRequestParts(draft);
  if(draft.savedRepair!==undefined)parts.push({savedRepair:draft.savedRepair});
  return parts;
}
function aad(scope:Scope, keyId:string, nextStep:number, phase:string, stagedFileCount:number):Buffer {
  return Buffer.from(JSON.stringify(["zoebuild:private-agent-checkpoint:v1",scope.userId,scope.buildProjectId,
    scope.operationId,scope.sourceVersion,scope.requestSha256,keyId,nextStep,phase,stagedFileCount]));
}
export function sealZoeAgentCheckpoint(scope:Scope, draft:ZoeAgentCheckpointDraft, keyring:AiCreditResultKeyring):Sealed {
  assertScope(scope); assertState(draft.state); assertReceiptScope(scope,draft.state);
  try{assertDurablePlacementDraft(draft);assertSavedRepairCheckpoint(draft,scope.sourceVersion);}catch{throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");}
  const keyId=keyring.activeKeyId, key=keyring.keys[keyId];
  if (!key || draft.format!==1 || typeof draft.userRequest!=="string" || !Array.isArray(draft.conversation) ||
      (draft.requestedPage!==null && typeof draft.requestedPage!=="string")) throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
  const plain=Buffer.from(JSON.stringify(draft));
  if(plain.length>MAX_CHECKPOINT_BYTES) throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
  const nonce=randomBytes(12), cipher=createCipheriv("aes-256-gcm",deriveKey(key),nonce);
  cipher.setAAD(aad(scope,keyId,draft.state.nextStep,draft.state.phase,draft.state.stagedEdits.length));
  const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
  return {keyId,nonce:nonce.toString("base64"),tag:cipher.getAuthTag().toString("base64"),
    ciphertext:ciphertext.toString("base64"),contentSha256:sha256(plain)};
}
export function openZoeAgentCheckpoint(scope:Scope, stored:Stored, keyring:AiCreditResultKeyring):ZoeAgentCheckpointDraft {
  assertScope(scope);
  if (stored.userId!==scope.userId || stored.buildProjectId!==scope.buildProjectId || stored.operationId!==scope.operationId ||
      stored.sourceVersion!==scope.sourceVersion || stored.requestSha256!==scope.requestSha256) throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  try {
    const key=keyring.keys[stored.keyId as AiCreditResultKeyId];
    if(!key || stored.ciphertext.length>Math.ceil(MAX_CHECKPOINT_BYTES/3)*4 || !/^[a-f0-9]{64}$/.test(stored.contentSha256)) throw Error("invalid");
    const nonce=Buffer.from(stored.nonce,"base64"),tag=Buffer.from(stored.tag,"base64");
    if(nonce.length!==12 || tag.length!==16) throw Error("invalid");
    const decipher=createDecipheriv("aes-256-gcm",deriveKey(key),nonce);
    decipher.setAAD(aad(scope,stored.keyId,stored.nextStep,stored.phase,stored.stagedFileCount));
    decipher.setAuthTag(tag);
    const plain=Buffer.concat([decipher.update(Buffer.from(stored.ciphertext,"base64")),decipher.final()]);
    if(plain.length>MAX_CHECKPOINT_BYTES || sha256(plain)!==stored.contentSha256) throw Error("invalid");
    const draft=JSON.parse(plain.toString("utf8")) as ZoeAgentCheckpointDraft;
    if(draft.format!==1 || typeof draft.userRequest!=="string" || !Array.isArray(draft.conversation) ||
       (draft.requestedPage!==null && typeof draft.requestedPage!=="string")) throw Error("invalid");
    assertState(draft.state); assertReceiptScope(scope,draft.state); assertDurablePlacementDraft(draft); assertSavedRepairCheckpoint(draft,scope.sourceVersion);
    if(draft.state.nextStep!==stored.nextStep || draft.state.phase!==stored.phase || draft.state.stagedEdits.length!==stored.stagedFileCount) throw Error("invalid");
    if(draft.funding!==undefined && draft.funding!=="paid" && draft.funding!=="free_generation") throw Error("invalid");
    return draft;
  } catch {throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");}
}

/** The same predicate is used for display and the locked recovery command.
 * A missing case is eligible only for the exact crash-before-receipt shape.
 * It is uncertainty, not evidence of no provider charge. */
function providerRecoveryKeys(userId:string,operationId:string,nextStep:number){
  const oldKey=`${operationId}:edit:step:${nextStep}`,newKey=`${operationId}:edit:step:${nextStep+1}`;
  return [oldKey,generationReservationKey(userId,oldKey,"free_generation"),newKey,generationReservationKey(userId,newKey,"free_generation")];
}
async function readProviderRecoveryHold(client:Pick<Prisma.TransactionClient,"aiCreditReservation">,input:{userId:string;operationId:string;nextStep:number;funding:"paid"|"free_generation"}){
  const keys=providerRecoveryKeys(input.userId,input.operationId,input.nextStep);
  const oldKey=keys[input.funding==="paid"?0:1]!;
  const reservations=await client.aiCreditReservation.findMany({where:{idempotencyKey:{in:keys}},select:{id:true,userId:true,idempotencyKey:true,status:true,settledUnits:true,settledAt:true,actualCostUsdNano:true,
    providerRequest:{select:{provider:true,clientRequestId:true,providerResponseId:true,providerHttpRequestId:true,receiptRecordedAt:true,receiptCostUsdNano:true,receiptUsageSha256:true,receiptPricingVersionId:true}},recoverableResult:{select:{reservationId:true}},
    reconciliationCase:{select:{userId:true,events:{where:{reasonCode:"AI_METERING_PROVIDER_OUTCOME_UNKNOWN"},select:{id:true},take:1}}}},take:4});
  const held=reservations[0],provider=held?.providerRequest;
  if(reservations.length!==1||!held||held.userId!==input.userId||held.idempotencyKey!==oldKey||held.status!=="reserved"||held.settledUnits!==0n||held.settledAt!==null||held.actualCostUsdNano!==null||held.recoverableResult!==null||!provider||(provider.provider!=="openai"&&provider.provider!=="deepseek")||!provider.clientRequestId||(provider.providerResponseId===null&&provider.providerHttpRequestId!==null)||provider.receiptRecordedAt!==null||provider.receiptCostUsdNano!==null||provider.receiptUsageSha256!==null||provider.receiptPricingVersionId!==null)return null;
  if(held.reconciliationCase){if(held.reconciliationCase.userId!==input.userId||held.reconciliationCase.events.length!==1)return null;}
  else if(provider.providerResponseId!==null||provider.providerHttpRequestId!==null)return null;
  return held;
}
export async function readProviderRecoveryConsent(client:PrismaClient,input:{userId:string;operationId:string;draft:ZoeAgentCheckpointDraft}){
  const {state,funding}=input.draft;
  if(funding!=="paid"&&funding!=="free_generation")return null;
  const consent:StandaloneProviderRecovery={nextStep:state.nextStep,draftSha256:candidateCommitRequestDigest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path))),acknowledgeUnresolvedHold:true};
  if(!prepareStandaloneProviderRecovery(state,consent))return null;
  const held=await readProviderRecoveryHold(client,{userId:input.userId,operationId:input.operationId,nextStep:state.nextStep,funding});
  return held?consent:null;
}

/** One private monotonic checkpoint per original metered task. No source or
 * billing writes. Reads recheck ownership; stale drafts remain recoverable for
 * a future explicit rebase/resume, but cannot replace saved source. */
export function createPrismaZoeAgentCheckpointStore(input:Readonly<{
  client:PrismaClient;userId:string;buildProjectId:string;operationId:string;sourceVersion:number;
  userRequest:string;conversation:readonly unknown[];requestedPage:string|null;
  keyring?:AiCreditResultKeyring;
  executionId?:string;
  funding?:ZoeAgentCheckpointDraft["funding"];
  placementReceipt?:ZoeAgentCheckpointDraft["placementReceipt"];
  savedRepair?:ZoeAgentCheckpointDraft["savedRepair"];
}>) {
  const scope:Scope={userId:input.userId,buildProjectId:input.buildProjectId,operationId:input.operationId,
    sourceVersion:input.sourceVersion,requestSha256:sha256(JSON.stringify(checkpointRequestParts(input)))};
  assertScope(scope);
  const keyring=input.keyring??checkpointKeyring();
  const draftFor=(state:ZoeAgentCheckpointState):ZoeAgentCheckpointDraft=>({format:1,userRequest:input.userRequest,
    conversation:input.conversation,requestedPage:input.requestedPage,
    ...(input.funding ? {funding:input.funding} : {}),...(input.placementReceipt?{placementReceipt:input.placementReceipt}:{}),...(input.savedRepair?{savedRepair:input.savedRepair}:{}),state});
  async function preserve(state:ZoeAgentCheckpointState, previousVerification?:ZoeAgentCheckpointState, existingMediaUpgrade=false, retainStandalonePreparation=false,repairEvidence?:StandaloneBrowserRepairEvidence|Readonly<{kind:"compiler-preflight";snapshotSha256:string;full?:readonly StandaloneFullCompilerLocation[]}>|Readonly<{kind:"compiler-repair-finalization"}>|Readonly<{kind:"standalone-repair-finalization"}>,standaloneRecovery=false,frontendRecoveryPaths?:ReadonlySet<string>):Promise<void> {
      if(frontendRecoveryPaths){
        if(standaloneRecovery||!previousVerification||existingMediaUpgrade||retainStandalonePreparation||repairEvidence||
          !input.funding||input.savedRepair||input.placementReceipt||scope.sourceVersion!==0||!isZoeOperationUuid(input.executionId)||
          !isSimpleFrontendRequest(input.userRequest,input.conversation)||readStandaloneDraftVerificationPlan(previousVerification)?.format!==2||
          JSON.stringify(state)!==JSON.stringify(prepareFrontendVerificationRecovery(previousVerification,frontendRecoveryPaths)))
          throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      }else if(standaloneRecovery){
        if(!previousVerification||existingMediaUpgrade||retainStandalonePreparation||repairEvidence||!input.funding||input.savedRepair||input.placementReceipt||scope.sourceVersion<1||!isZoeOperationUuid(input.executionId)||JSON.stringify(state)!==JSON.stringify(prepareStandaloneVerificationRecovery(previousVerification)))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      }else if(repairEvidence){
        if(!previousVerification||existingMediaUpgrade||retainStandalonePreparation||!input.funding||JSON.stringify(state)!==JSON.stringify("kind" in repairEvidence?(repairEvidence.kind==="compiler-repair-finalization"?finalizeStandaloneCompilerRepair(previousVerification):repairEvidence.kind==="standalone-repair-finalization"?finalizeStandaloneRepair(previousVerification):reopenStandaloneCompilerPreflight(previousVerification,repairEvidence.snapshotSha256,repairEvidence.full)):reopenStandaloneBrowserRepair(previousVerification,repairEvidence)))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      }else if(retainStandalonePreparation){
        if(!previousVerification||existingMediaUpgrade||!input.funding||previousVerification.standaloneDependencyPreparation!==undefined||!state.standaloneDependencyPreparation||
          JSON.stringify(state)!==JSON.stringify({...previousVerification,standaloneDependencyPreparation:state.standaloneDependencyPreparation}))
          throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      }else if(state.standaloneDependencyPreparation!==undefined||previousVerification?.standaloneDependencyPreparation!==undefined){
        throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      }
      if(existingMediaUpgrade && !previousVerification)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_MEDIA_UPGRADE_CONFLICT");
      // A Runner result or explicit capability transition resolves state at the SAME model ordinal.
      // CAS the exact encrypted draft digest; no model call was consumed here.
      let previousDigest:string|null=null;
      let declinedImageRequestId:string|undefined;
      if(previousVerification){
        assertState(previousVerification);
        const beginIntermediate=previousVerification.phase==="working" && state.phase==="verification-pending" && state.verificationPurpose==="intermediate";
        const retry=agentReverificationState(previousVerification)??agentStalledFinalizationState(previousVerification);
        const beginVerificationRetry=retry!==null && JSON.stringify(retry)===JSON.stringify(state);
        const finishVerification=previousVerification.phase==="verification-pending" && (state.phase==="working"||state.phase==="proposal-ready") &&
          (previousVerification.verificationPurpose!=="intermediate" || state.phase==="working");
        // Same ordinal, same pending draft: update only the bounded diagnostic.
        const withoutPause=(value:ZoeAgentCheckpointState)=>{const {verificationPause:_,verificationInterruption:__,...rest}=value;return JSON.stringify(rest);};
        const refreshPause=previousVerification.phase==="verification-pending" && state.phase==="verification-pending" &&
          withoutPause(previousVerification)===withoutPause(state);
        const withoutReceipt=(value:ZoeAgentCheckpointState)=>{const {verifiedCandidate:_,...rest}=value;return JSON.stringify(rest);};
        const refreshReceipt=previousVerification.phase==="proposal-ready" && state.phase==="proposal-ready" &&
          hasRetainableCandidateEvidence(state.verifiedCandidate) && withoutReceipt(previousVerification)===withoutReceipt(state);
        // A media receipt resolves only the exact persisted intent, without
        // changing source, inspection or the already-consumed text ordinal.
        let finishImage=false;
        let finishDeclinedImage=false;
        if(previousVerification.pendingImage && !state.pendingImage && state.phase==="working"){
          const {pendingImage,...rest}=previousVerification;
          const observation=state.observations.at(-1);
          try{
            const response=observation?.response as {assetId?:string;reference?:string;reason?:unknown}|undefined;
            if(observation?.action==="media-generation-declined"&&scope.sourceVersion===0&&previousVerification.optionalImageGeneration===true&&isAgentImageDeclineReason(response?.reason)){
              const expected=agentImageDeclinedObservation(pendingImage,response.reason);
              finishDeclinedImage=JSON.stringify(state)===JSON.stringify({...rest,phase:"working",observations:[...rest.observations,expected]});
              finishImage=finishDeclinedImage;
            }else if(typeof response?.assetId==="string"&&typeof response.reference==="string"){
              const expected=agentImageObservation(pendingImage,{state:"ready",assetId:response.assetId,reference:response.reference});
              finishImage=JSON.stringify(state)===JSON.stringify({...rest,phase:"working",observations:[...rest.observations,expected]});
            }
          }catch{/* mismatched or malformed receipt fails closed */}
        }
        const exactUpgrade=existingMediaUpgrade && canUpgradeZoeAgentExistingMedia(previousVerification) &&
          JSON.stringify(state)===JSON.stringify(upgradeZoeAgentExistingMediaState(previousVerification));
        if(!standaloneRecovery && !frontendRecoveryPaths && (existingMediaUpgrade ? !exactUpgrade : ((!beginIntermediate && !beginVerificationRetry && !finishVerification && !refreshPause && !finishImage && !refreshReceipt && !retainStandalonePreparation && !repairEvidence) ||
          (previousVerification.pendingImage!==undefined && !finishImage) ||
          previousVerification.mediaGeneration!==state.mediaGeneration ||
          previousVerification.optionalImageGeneration!==state.optionalImageGeneration ||
          previousVerification.nextStep!==state.nextStep || previousVerification.mediaReuse!==state.mediaReuse ||
          previousVerification.mediaOptimization!==state.mediaOptimization ||
          previousVerification.functionalVerification!==state.functionalVerification ||
          previousVerification.publicProgress!==state.publicProgress ||
          previousVerification.shopifyDiscoveryBinding!==state.shopifyDiscoveryBinding ||
          previousVerification.databaseSchemaBinding!==state.databaseSchemaBinding ||
          previousVerification.shopifyApproval!==state.shopifyApproval ||
          previousVerification.shopifyMediaApproval!==state.shopifyMediaApproval ||
          previousVerification.sourceScope!==state.sourceScope ||
          previousVerification.standaloneFunctionalTesting!==state.standaloneFunctionalTesting ||
          JSON.stringify(previousVerification.browserChecks)!==JSON.stringify(state.browserChecks) ||
          JSON.stringify(previousVerification.browserPlanCorrections)!==JSON.stringify(state.browserPlanCorrections) ||
          JSON.stringify(previousVerification.stagedEdits)!==JSON.stringify(state.stagedEdits))))
          throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
        if(finishDeclinedImage)declinedImageRequestId=previousVerification.pendingImage!.requestId;
        previousDigest=sha256(JSON.stringify(draftFor(previousVerification)));
      }
      const sealed=sealZoeAgentCheckpoint(scope,draftFor(state),keyring);
      try {
        await input.client.$transaction(async tx=>{
          // Lock both owner and saved source identity for the duration of this
          // short write; never hold a DB transaction while running the model.
          const authorized=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
            WHERE b.id=${scope.buildProjectId} AND c."ownerId"=${scope.userId} AND c."archivedAt" IS NULL
              AND b.status<>'archived' AND c."currentVersion"=${scope.sourceVersion} FOR SHARE OF b,c`;
          if(authorized.length!==1) throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          // Serialize all zero-head writes with explicit Stop and the next
          // admission. A canceled old request cannot create its first checkpoint
          // after another request has recovered the original launch.
          if(scope.sourceVersion===0||input.executionId!==undefined){
            if(!isZoeOperationUuid(input.executionId))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
            const active=await tx.$queryRaw<Array<{id:string}>>`SELECT r.id FROM "BuildRun" r WHERE r.id=${input.executionId} AND r."buildProjectId"=${scope.buildProjectId} AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'userId'=${scope.userId} AND r.meta->>'operationId'=${scope.operationId} AND r.meta->>'sourceVersion'=${String(scope.sourceVersion)} FOR UPDATE OF r`;
            if(active.length!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          }
          // A terminal standalone draft cannot be advanced by a stale model writer.
          // Inspect the encrypted row only in this narrow lane; ordinary saves
          // retain their existing SQL/CAS behavior.
          if(state.sourceScope==="standalone-draft"&&!previousVerification){
            const existing=await tx.$queryRaw<Stored[]>`SELECT * FROM "ZoeBuildAgentCheckpoint"
              WHERE "buildProjectId"=${scope.buildProjectId} AND "userId"=${scope.userId} AND "operationId"=${scope.operationId} FOR UPDATE`;
            if(existing.length>1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
            if(existing[0]){
              const current=openZoeAgentCheckpoint(scope,existing[0],keyring);
              if(current.state.standaloneFunctionalTesting!==state.standaloneFunctionalTesting||current.state.standaloneDependencyPreparation!==undefined)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
            }
          }
          if(previousVerification){
            const pending=await tx.$queryRaw<Array<{phase:string;nextStep:number;contentSha256:string}>>`
              SELECT phase,"nextStep","contentSha256" FROM "ZoeBuildAgentCheckpoint"
              WHERE "buildProjectId"=${scope.buildProjectId} AND "userId"=${scope.userId} AND "operationId"=${scope.operationId}
                AND "sourceVersion"=${scope.sourceVersion} AND "requestSha256"=${scope.requestSha256} FOR UPDATE`;
            const found=pending[0];
            // Idempotent same-result retry is allowed; a competing result is not.
            if(pending.length!==1 || !found || found.nextStep!==state.nextStep ||
              !((found.phase===previousVerification.phase && found.contentSha256===previousDigest) ||
                (found.phase===state.phase && found.contentSha256===sealed.contentSha256)))
              throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          }
          // The edit route holds the exclusive project execution claim. A frozen
          // request may already have a reservation/result at nextStep in either
          // funding lane, even if its checkpoint write was interrupted. Never
          // change that request's schema or skip/re-dispatch its paid ordinal.
          if(standaloneRecovery||frontendRecoveryPaths){
            // The owner/project/execution and encrypted checkpoint are locked above.
            // Require a prior terminal epoch and the appropriate database identity (or its absence).
            const prior=await tx.$queryRaw<Array<{id:string;status:string;completedAt:Date|null}>>`SELECT id,status::text AS status,"completedAt" FROM "BuildRun" WHERE "buildProjectId"=${scope.buildProjectId} AND id<>${input.executionId} AND operation='ai_edit' AND meta->>'kind'='zoe-agent-execution-v1' AND meta->>'userId'=${scope.userId} AND meta->>'operationId'=${scope.operationId} AND meta->>'sourceVersion'=${String(scope.sourceVersion)} ORDER BY "createdAt" DESC,id DESC LIMIT 1`;
            if(prior.length!==1||!prior[0]!.completedAt||!["failed","succeeded","canceled"].includes(prior[0]!.status))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
            if(frontendRecoveryPaths){
              // Unlike managed-database recovery, zero-head frontend recovery
              // must have NO database identity or migration/runtime history.
              if(await tx.buildResource.count({where:{buildProjectId:scope.buildProjectId,type:"database"}})||
                 await tx.buildRun.count({where:{buildProjectId:scope.buildProjectId,OR:[{operation:"migrate"},{provider:{startsWith:"zoebuild-verification-"}},{status:{in:["queued","running"]},id:{not:input.executionId}}]}}))
                throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
            }else if(!await (await import("./zoeStandaloneDraftAuthority")).readStandaloneApplicationIdentity(tx,{ownerId:scope.userId,projectId:scope.buildProjectId,sourceVersion:scope.sourceVersion}))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
            // Check unresolved reservations across the original text operation,
            // including hashed Free ordinals. Bound this narrow recovery transition.
            if(state.nextStep>4096)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
            const freeKeys=[`${scope.operationId}:edit`,`${scope.operationId}:intent`,`${scope.operationId}:answer`,...Array.from({length:state.nextStep+1},(_,i)=>`${scope.operationId}:edit:step:${i}`)].map(key=>generationReservationKey(scope.userId,key,"free_generation"));
            if(await tx.aiCreditReservation.count({where:{userId:scope.userId,status:"reserved",OR:[{idempotencyKey:{startsWith:`${scope.operationId}:`}},{idempotencyKey:{in:freeKeys}}]}}))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          }
          // Recheck the canonical atomic job/credit claim before consuming a
          // declined intent. A held reservation or any job forbids this transition.
          if(declinedImageRequestId){
            const operation=`zb:media:${declinedImageRequestId}`;
            const keys=[generationReservationKey(scope.userId,operation,undefined),generationReservationKey(scope.userId,operation,"free_generation")];
            if(await tx.buildMediaGenerationJob.findUnique({where:{id:declinedImageRequestId},select:{id:true}})||
              await tx.aiCreditReservation.findFirst({where:{idempotencyKey:{in:keys}},select:{id:true}}))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          }
          if(existingMediaUpgrade||repairEvidence||standaloneRecovery||frontendRecoveryPaths){
            const operationKey=`${scope.operationId}:edit:step:${state.nextStep}`;
            const keys=[generationReservationKey(scope.userId,operationKey,undefined),
              generationReservationKey(scope.userId,operationKey,"free_generation")];
            if(await tx.aiCreditReservation.findFirst({where:{idempotencyKey:{in:keys}},select:{id:true}}))
              throw new ZoeAgentCheckpointError(repairEvidence||standaloneRecovery||frontendRecoveryPaths?"AGENT_CHECKPOINT_CONFLICT":"AGENT_CHECKPOINT_MEDIA_UPGRADE_RESERVED");
          }
          await tx.$executeRaw`INSERT INTO "ZoeBuildAgentCheckpoint" ("buildProjectId","userId","operationId","sourceVersion","requestSha256",
            "nextStep","phase","stagedFileCount","keyId","nonce","tag","ciphertext","contentSha256","updatedAt")
            VALUES (${scope.buildProjectId},${scope.userId},${scope.operationId},${scope.sourceVersion},${scope.requestSha256},
              ${state.nextStep},${state.phase},${state.stagedEdits.length},${sealed.keyId},${sealed.nonce},${sealed.tag},${sealed.ciphertext},${sealed.contentSha256},(clock_timestamp() AT TIME ZONE 'UTC'))
            ON CONFLICT ("buildProjectId","userId","operationId") DO UPDATE SET
              "nextStep"=EXCLUDED."nextStep","phase"=EXCLUDED."phase","stagedFileCount"=EXCLUDED."stagedFileCount",
              "keyId"=EXCLUDED."keyId","nonce"=EXCLUDED."nonce","tag"=EXCLUDED."tag","ciphertext"=EXCLUDED."ciphertext",
              "contentSha256"=EXCLUDED."contentSha256","updatedAt"=(clock_timestamp() AT TIME ZONE 'UTC')
            WHERE "ZoeBuildAgentCheckpoint"."sourceVersion"=EXCLUDED."sourceVersion"
              AND "ZoeBuildAgentCheckpoint"."requestSha256"=EXCLUDED."requestSha256"
              AND "ZoeBuildAgentCheckpoint"."commitOutcome" IS NULL AND "ZoeBuildAgentCheckpoint"."keyId"<>'discarded'
              AND (("ZoeBuildAgentCheckpoint"."phase"='working'
                    AND "ZoeBuildAgentCheckpoint"."nextStep"+1=EXCLUDED."nextStep" AND ${previousDigest}::text IS NULL)
                OR ("ZoeBuildAgentCheckpoint"."phase"=${previousVerification?.phase??null}::text
                    AND "ZoeBuildAgentCheckpoint"."nextStep"=EXCLUDED."nextStep"
                    AND "ZoeBuildAgentCheckpoint"."contentSha256"=${previousDigest}::text))`;
          const rows=await tx.$queryRaw<Array<{sourceVersion:number;requestSha256:string;nextStep:number;phase:string;contentSha256:string}>>`
            SELECT "sourceVersion","requestSha256","nextStep","phase","contentSha256" FROM "ZoeBuildAgentCheckpoint"
            WHERE "buildProjectId"=${scope.buildProjectId} AND "userId"=${scope.userId} AND "operationId"=${scope.operationId}`;
          const saved=rows[0];
          if(rows.length!==1 || !saved || saved.sourceVersion!==scope.sourceVersion || saved.requestSha256!==scope.requestSha256 ||
              saved.nextStep<state.nextStep || ((previousVerification || state.pendingImage) && saved.nextStep!==state.nextStep) ||
              (saved.nextStep===state.nextStep && saved.contentSha256!==sealed.contentSha256))
            throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          if(saved.contentSha256===sealed.contentSha256)await requireRetainedStorageCapacity(tx,scope.userId);
          // An older exact-task replay cannot roll the durable draft backward.
        });
      } catch(error) {if(error instanceof ZoeAgentCheckpointError) throw error; throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_UNAVAILABLE");}
    }
  return {
    preserve:(state:ZoeAgentCheckpointState,previousVerification?:ZoeAgentCheckpointState)=>{
      // The ordinary agent may finalize a repaired standalone draft on resume.
      // Reuse the exact same-ordinal CAS and dual-funding reservation fence.
      const last=state.observations.at(-1);
      if(previousVerification&&state.sourceScope==="standalone-draft"&&last?.action==="standalone-draft-prepared"&&
         (last.arguments.browserRepairFrom!==undefined||last.arguments.compilerRepairFrom!==undefined)){
        if(input.funding!=="paid"&&input.funding!=="free_generation")throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
        return preserve(state,previousVerification,false,false,{kind:"standalone-repair-finalization"});
      }
      return preserve(state,previousVerification);
    },
    /** Recover only a final ordinary candidate under the existing funded,
     * exclusive execution. The global Runner build-slot probe is a quiescence
     * check, not candidate success evidence. No old receipt is promoted. */
    async recoverStandaloneVerification(previous:ZoeAgentCheckpointState):Promise<ZoeAgentCheckpointState>{
      const state=prepareStandaloneVerificationRecovery(previous);
      if(!state||!isZoeOperationUuid(input.executionId)||input.placementReceipt||input.savedRepair||!input.funding||scope.sourceVersion<1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      const {confirmRunnerQuiescent}=await import("./standaloneSyntheticBrowserDebug");
      if(!await confirmRunnerQuiescent({ownerId:scope.userId,projectId:scope.buildProjectId,sourceVersion:scope.sourceVersion,attemptId:previous.verificationInterruption?.verificationId??input.executionId,snapshotSha256:verificationRetryDraftDigest(previous)}))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      await preserve(state,previous,false,false,undefined,true);
      return state;
    },
    /** Reclassify only an initial, completed browser-local candidate. No source
     * save, paid model step or migration is performed by this transition. */
    async recoverFrontendVerification(previous:ZoeAgentCheckpointState,workspace:WorkspaceStateV2):Promise<ZoeAgentCheckpointState|null>{
      if(scope.sourceVersion!==0||!isZoeOperationUuid(input.executionId)||input.placementReceipt||input.savedRepair||!input.funding||
        input.requestedPage!==null||!isSimpleFrontendRequest(input.userRequest,input.conversation))return null;
      const [{pathOf},{listZoeEditableFiles},{prepareTanstackReviewedEdit}]=await Promise.all([
        import("@zoeskoul/learner-workspace/ide/fsTree"),import("./zoeTargetedSourceEdit"),import("./zoeTanstackEditProposal")]);
      if(!hasFrontendOnlyBase(workspace.nodes.flatMap(node=>node.kind==="file"?[{path:pathOf(workspace.nodes,node.id),content:node.binary?null:node.content}]:[])))return null;
      if(readStandaloneDraftVerificationPlan(previous)?.format!==2)return null;
      const paths=new Set(listZoeEditableFiles(workspace,null).map(file=>file.path));
      const state=prepareFrontendVerificationRecovery(previous,paths);
      if(!state)return null;
      // The existing ordinary source policy must accept all staged bytes.
      try{prepareTanstackReviewedEdit({workspace,baseVersion:scope.sourceVersion,summary:state.proposalSummary!,
        drafts:state.stagedEdits,fullyInspectedPaths:state.fullyReadPaths,requestedPage:null});}
      catch{return null;}
      const {confirmRunnerQuiescent}=await import("./standaloneSyntheticBrowserDebug");
      if(!await confirmRunnerQuiescent({ownerId:scope.userId,projectId:scope.buildProjectId,sourceVersion:scope.sourceVersion,
        attemptId:input.executionId,snapshotSha256:previous.standaloneDependencyPreparation?.snapshotSha256??verificationRetryDraftDigest(previous)}))
        throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      await preserve(state,previous,false,false,undefined,false,paths);
      return state;
    },
    /** Explicitly retire one provider-bound, unresolved ordinal without resolving
     * its hold. A supplied transaction belongs to the canonical admission so
     * checkpoint advancement, review journal and execution claim commit together. */
    async prepareProviderRecovery(previous:ZoeAgentCheckpointState,consent:StandaloneProviderRecovery,executionId:string,admissionTx?:Prisma.TransactionClient):Promise<ZoeAgentCheckpointState>{
      const state=prepareStandaloneProviderRecovery(previous,consent);
      const funding=input.funding;
      if(!state||(funding!=="paid"&&funding!=="free_generation")||!isZoeOperationUuid(executionId))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      const previousDigest=sha256(JSON.stringify(draftFor(previous)));
      const sealed=sealZoeAgentCheckpoint(scope,draftFor(state),keyring);
      const keys=providerRecoveryKeys(scope.userId,scope.operationId,previous.nextStep);
      const oldKey=keys[funding==="paid"?0:1]!;
      try{
        const prepare=async(tx:Prisma.TransactionClient)=>{
          const authorized=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
            WHERE b.id=${scope.buildProjectId} AND b."stackId"='tanstack-start-v1' AND b.status='draft' AND c."ownerId"=${scope.userId} AND c."visibility"='private' AND c."scopeKind"='personal' AND c."archivedAt" IS NULL AND c."currentVersion"=${scope.sourceVersion} FOR SHARE OF b,c`;
          if(authorized.length!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          const active=await tx.$queryRaw<Array<{id:string}>>`SELECT r.id FROM "BuildRun" r WHERE r.id=${executionId} AND r."buildProjectId"=${scope.buildProjectId} AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'userId'=${scope.userId} AND r.meta->>'operationId'=${scope.operationId} AND r.meta->>'sourceVersion'=${String(scope.sourceVersion)} FOR UPDATE OF r`;
          if(active.length!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          const pending=await tx.$queryRaw<Array<{nextStep:number;contentSha256:string}>>`SELECT "nextStep","contentSha256" FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${scope.buildProjectId} AND "userId"=${scope.userId} AND "operationId"=${scope.operationId} AND "sourceVersion"=${scope.sourceVersion} AND "requestSha256"=${scope.requestSha256} AND phase='working' AND "commitOutcome" IS NULL FOR UPDATE`;
          if(pending.length!==1||pending[0]?.nextStep!==previous.nextStep||pending[0]?.contentSha256!==previousDigest)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          // Same wallet fence as reserveAiCredits, without creating or changing a wallet.
          const wallet=await tx.$queryRaw<Array<{userId:string}>>`SELECT "userId" FROM "AiCreditWallet" WHERE "userId"=${scope.userId} FOR UPDATE`;
          if(wallet.length!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          const locked=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "AiCreditReservation" WHERE "idempotencyKey"=${oldKey} AND "userId"=${scope.userId} FOR UPDATE`;
          if(locked.length!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          const held=await readProviderRecoveryHold(tx,{userId:scope.userId,operationId:scope.operationId,nextStep:previous.nextStep,funding});
          if(!held||held.id!==locked[0]?.id||(!held.reconciliationCase&&!admissionTx))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          if(!held.reconciliationCase)await recordUncertainAiCreditChargeInTransaction(tx,{userId:scope.userId,idempotencyKey:oldKey,reason:"AI_METERING_PROVIDER_OUTCOME_UNKNOWN"});
          // Review journal + checkpoint only. The old reservation, provider
          // evidence, wallet and allocations remain untouched.
          const changed=await tx.$executeRaw`UPDATE "ZoeBuildAgentCheckpoint" SET "nextStep"=${state.nextStep},"keyId"=${sealed.keyId},nonce=${sealed.nonce},tag=${sealed.tag},ciphertext=${sealed.ciphertext},"contentSha256"=${sealed.contentSha256},"updatedAt"=(clock_timestamp() AT TIME ZONE 'UTC')
            WHERE "buildProjectId"=${scope.buildProjectId} AND "userId"=${scope.userId} AND "operationId"=${scope.operationId} AND "sourceVersion"=${scope.sourceVersion} AND "requestSha256"=${scope.requestSha256} AND phase='working' AND "commitOutcome" IS NULL AND "nextStep"=${previous.nextStep} AND "contentSha256"=${previousDigest}`;
          if(changed!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
          await requireRetainedStorageCapacity(tx,scope.userId);
        };
        if(admissionTx)await prepare(admissionTx);
        else await input.client.$transaction(prepare,{isolationLevel:"ReadCommitted"});
        return state;
      }catch(error){if(error instanceof ZoeAgentCheckpointError)throw error;throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_UNAVAILABLE");}
    },
    /** Caller holds the existing exclusive funded execution. No new model
     * ordinal, source save, credential or build grant is created. */
    async retainStandaloneDependencies(previous:ZoeAgentCheckpointState,preparation:ZoeStandaloneDependencyPreparation):Promise<string>{
      const state={...previous,standaloneDependencyPreparation:preparation};
      await preserve(state,previous,false,true);
      return sha256(JSON.stringify(draftFor(state)));
    },
    /** Exact terminal rejection, same ordinal CAS. No existing reservation may
     * be replaced with changed model input. */
    async reopenStandaloneBrowserRepair(previous:ZoeAgentCheckpointState,evidence:StandaloneBrowserRepairEvidence):Promise<ZoeAgentCheckpointState>{
      const state=reopenStandaloneBrowserRepair(previous,evidence);
      await preserve(state,previous,false,false,evidence);
      return state;
    },
    /** Compiler preflight cannot grant a build, migration or promotion. The
     * same funded-lane CAS and dual-funding fence as browser repair apply. */
    async reopenStandaloneCompilerPreflight(previous:ZoeAgentCheckpointState,snapshotSha256:string,full?:readonly StandaloneFullCompilerLocation[]):Promise<ZoeAgentCheckpointState|null>{
      if(input.funding!=="paid"&&input.funding!=="free_generation")throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      const state=reopenStandaloneCompilerPreflight(previous,snapshotSha256,full);
      if(!state)return null;
      await preserve(state,previous,false,false,{kind:"compiler-preflight",snapshotSha256,...(full===undefined?{}:{full})});
      return state;
    },
    async finalizeStandaloneCompilerRepair(previous:ZoeAgentCheckpointState):Promise<ZoeAgentCheckpointState>{
      if(input.funding!=="paid"&&input.funding!=="free_generation")throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      const state=finalizeStandaloneCompilerRepair(previous);
      if(!state)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
      await preserve(state,previous,false,false,{kind:"compiler-repair-finalization"});
      return state;
    },
    /** Caller must hold the existing exclusive authenticated agent execution. */
    async upgradeExistingMedia(previous:ZoeAgentCheckpointState):Promise<ZoeAgentCheckpointState>{
      if(input.placementReceipt||!canUpgradeZoeAgentExistingMedia(previous))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_MEDIA_UPGRADE_CONFLICT");
      const upgraded=upgradeZoeAgentExistingMediaState(previous);
      await preserve(upgraded,previous,true);
      return upgraded;
    },
    async read():Promise<ZoeAgentCheckpointDraft|null> {
      try {
        const rows=await input.client.$queryRaw<Stored[]>`SELECT d.* FROM "ZoeBuildAgentCheckpoint" d
          JOIN "BuildProject" b ON b.id=d."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
          WHERE d."buildProjectId"=${scope.buildProjectId} AND d."userId"=${scope.userId} AND d."operationId"=${scope.operationId}
            AND d."commitOutcome" IS NULL AND d."keyId"<>'discarded'
            AND c."ownerId"=${scope.userId} AND c."archivedAt" IS NULL AND b.status<>'archived'`;
        if(rows.length===0)return null;
        if(rows.length!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
        return openZoeAgentCheckpoint(scope,rows[0]!,keyring);
      } catch(error) {if(error instanceof ZoeAgentCheckpointError)throw error;throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_UNAVAILABLE");}
    },
  };
}

/** Authenticated owner discovery, independent of generation entitlement or credits.
 * No decrypted instructions or source in the list. Keep old revisions exportable. */
export async function listOwnedZoeAgentCheckpoints(input:Readonly<{client:PrismaClient;userId:string;buildProjectId:string}>) {
  return input.client.$queryRaw<Array<{operationId:string;sourceVersion:number;nextStep:number;phase:string;stagedFileCount:number;updatedAt:Date}>>`
    SELECT d."operationId",d."sourceVersion",d."nextStep",d.phase,d."stagedFileCount",d."updatedAt"
    FROM "ZoeBuildAgentCheckpoint" d JOIN "BuildProject" b ON b.id=d."buildProjectId"
    JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE d."buildProjectId"=${input.buildProjectId} AND d."userId"=${input.userId}
      AND c."ownerId"=${input.userId} AND c."archivedAt" IS NULL AND b.status<>'archived'
      AND d."commitOutcome" IS NULL AND d."keyId"<>'discarded'
      AND (d.phase IN ('working','media-pending') OR d."stagedFileCount">0)
    ORDER BY d."updatedAt" DESC,d."operationId" DESC LIMIT 20`;
}

/** Resolve the frozen task from authenticated storage, not browser prompt/context.
 * The caller checks current source version before using it for execution. */
export async function readOwnedZoeAgentCheckpoint(input:Readonly<{
  client:PrismaClient;userId:string;buildProjectId:string;operationId:string;keyring?:AiCreditResultKeyring;
}>):Promise<{sourceVersion:number;contentSha256:string;draft:ZoeAgentCheckpointDraft}|null> {
  const rows=await input.client.$queryRaw<Stored[]>`SELECT d.* FROM "ZoeBuildAgentCheckpoint" d
    JOIN "BuildProject" b ON b.id=d."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE d."buildProjectId"=${input.buildProjectId} AND d."userId"=${input.userId} AND d."operationId"=${input.operationId}
      AND d."commitOutcome" IS NULL AND d."keyId"<>'discarded'
      AND c."ownerId"=${input.userId} AND c."archivedAt" IS NULL AND b.status<>'archived'`;
  if(rows.length===0)return null;
  if(rows.length!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  const row=rows[0]!;
  const draft=openZoeAgentCheckpoint({userId:input.userId,buildProjectId:input.buildProjectId,operationId:input.operationId,
    sourceVersion:row.sourceVersion,requestSha256:row.requestSha256},row,input.keyring??checkpointKeyring());
  if(sha256(JSON.stringify(checkpointRequestParts(draft)))!==row.requestSha256)
    throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
  return {sourceVersion:row.sourceVersion,contentSha256:row.contentSha256,draft};
}

/** Explicit resume after an upgrade, limited to an unsubmitted initial media
 * intent. Completed text ordinals retain their original ledger identities.
 * This does not authorize another dispatch of an existing reservation or job. */
export function mayRebindUnsubmittedInitialMediaFunding(checkpoint: {sourceVersion:number;draft:ZoeAgentCheckpointDraft}, funding:ZoeAgentCheckpointDraft["funding"]):boolean {
  const {draft}=checkpoint, state=draft.state;
  return checkpoint.sourceVersion===0 && draft.funding==="free_generation" && funding==="paid" &&
    state.phase==="media-pending" && !!state.pendingImage && state.nextStep>0 && state.nextStep<=4096 &&
    state.mediaGeneration===true && !state.sourceScope && !state.shopifyDiscoveryBinding && !state.databaseSchemaBinding &&
    !state.verifiedCandidate && !draft.placementReceipt && !draft.savedRepair && !state.mediaOptimization;
}

/** Called ONLY in retained execution admission, after exclusive project
 * ownership, the current source, terminal prior epoch and exact digest have
 * been checked. The new grant and resealed checkpoint commit atomically. */
export async function rebindUnsubmittedInitialMediaFunding(tx:Prisma.TransactionClient,input:{
  userId:string;buildProjectId:string;operationId:string;
  checkpoint:NonNullable<Awaited<ReturnType<typeof readOwnedZoeAgentCheckpoint>>>;
  funding:"paid"|"free_generation";keyring?:AiCreditResultKeyring;
}) {
  const {checkpoint,userId,buildProjectId,operationId,funding}=input;
  const conflict=()=>new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  if(!mayRebindUnsubmittedInitialMediaFunding(checkpoint,funding))throw conflict();
  const {draft}=checkpoint, state=draft.state, sourceVersion=checkpoint.sourceVersion;
  // The wallet lock also serializes the existing media claim/reservation path.
  // Recheck freeze under that lock, without creating or changing a wallet.
  const wallets=await tx.$queryRaw<Array<{riskFrozenAt:Date|null}>>`SELECT "riskFrozenAt" FROM "AiCreditWallet" WHERE "userId"=${userId} FOR UPDATE`;
  if(wallets.length!==1||wallets[0]!.riskFrozenAt!==null)throw conflict();
  const mediaId=state.pendingImage!.requestId;
  const operations=[`zb:media:${mediaId}`,`${operationId}:edit:step:${state.nextStep}`];
  const keys=operations.flatMap(key=>[key,generationReservationKey(userId,key,"free_generation")]);
  if(await tx.buildMediaGenerationJob.findUnique({where:{id:mediaId},select:{id:true}})||
    await tx.aiCreditReservation.findFirst({where:{idempotencyKey:{in:keys}},select:{id:true}}))throw conflict();
  const freeKeys=[`${operationId}:edit`,`${operationId}:intent`,`${operationId}:answer`,
    ...Array.from({length:state.nextStep+1},(_,i)=>`${operationId}:edit:step:${i}`)].map(key=>generationReservationKey(userId,key,"free_generation"));
  if(await tx.aiCreditReservation.count({where:{userId,status:"reserved",OR:[
    {idempotencyKey:{startsWith:`${operationId}:`}},{idempotencyKey:{in:freeKeys}}]}}))throw conflict();
  const requestSha256=sha256(JSON.stringify(checkpointRequestParts(draft)));
  const sealed=sealZoeAgentCheckpoint({userId,buildProjectId,operationId,sourceVersion,requestSha256},
    {...draft,funding},input.keyring??checkpointKeyring());
  const changed=await tx.$executeRaw`UPDATE "ZoeBuildAgentCheckpoint" SET
    "keyId"=${sealed.keyId},nonce=${sealed.nonce},tag=${sealed.tag},ciphertext=${sealed.ciphertext},
    "contentSha256"=${sealed.contentSha256},"updatedAt"=(clock_timestamp() AT TIME ZONE 'UTC')
    WHERE "buildProjectId"=${buildProjectId} AND "userId"=${userId} AND "operationId"=${operationId}
      AND "sourceVersion"=${sourceVersion} AND "requestSha256"=${requestSha256}
      AND phase='media-pending' AND "nextStep"=${state.nextStep} AND "commitOutcome" IS NULL
      AND "keyId"<>'discarded' AND "contentSha256"=${checkpoint.contentSha256}`;
  if(changed!==1)throw conflict();
  return sealed.contentSha256;
}

/** Called only inside verification-only admission, with ownership, current
 * head and exact pending checkpoint locked. Reseal changed AAD and discard
 * the old Runner correlation in the same transaction as the new claim. */
export async function rebindCompatibilityCheckpoint(tx:Prisma.TransactionClient,input:{
  userId:string;buildProjectId:string;operationId:string;sourceVersion:number;
  checkpoint:NonNullable<Awaited<ReturnType<typeof readOwnedZoeAgentCheckpoint>>>;
}){
  const {checkpoint,userId,buildProjectId,operationId,sourceVersion}=input;
  const {draft}=checkpoint;
  const {verificationPause,verificationInterruption,...state}=draft.state;
  const conflict=()=>new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  if(state.phase!=="verification-pending"||state.sourceScope||state.verificationPurpose||state.functionalVerification||
    state.shopifyDiscoveryBinding||state.databaseSchemaBinding||draft.savedRepair||checkpoint.sourceVersion<1||
    (sourceVersion!==checkpoint.sourceVersion+1&&
      (sourceVersion!==checkpoint.sourceVersion||!obsoleteCompatibilityResult(draft.state))))throw conflict();
  if(checkpoint.sourceVersion!==sourceVersion){
    const {readManagedBinaryRevisionInTransaction}=await import("./readManagedBinaryRevisionInTransaction");
    const {projectEditorReferenceWorkspace}=await import("./projectEditorReferenceWorkspace");
    const {prepareCompatibleProject}=await import("@zoeskoul/build-preparation");
    const scope={ownerId:userId,buildProjectId};
    const read=async(version:number)=>{
      const record=await readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion:version});
      if(!record)throw conflict();
      const bindings=record.kind==="managed"?[...record.revision.bindings].sort((a,b)=>a.nodeId.localeCompare(b.nodeId)):null;
      return {bindings,editor:projectEditorReferenceWorkspace({scope,sourceVersion:version,record})};
    };
    const base=await read(checkpoint.sourceVersion),head=await read(sourceVersion);
    if(!isDeepStrictEqual(base.bindings,head.bindings))throw conflict();
    const {workspace,inspection}=prepareCompatibleProject(base.editor.workspace,checkpoint.sourceVersion,"tanstack-start-v1",base.editor.references);
    if(state.stagedEdits.some(e=>inspection.restore.includes(e.path))||
      !matchesCompatibilityRevision({...base.editor,workspace},head.editor,new Set(base.editor.workspace.nodes.map(n=>n.id))))throw conflict();
  }
  const requestSha256=sha256(JSON.stringify(checkpointRequestParts(draft)));
  const sealed=sealZoeAgentCheckpoint({userId,buildProjectId,operationId,requestSha256,sourceVersion},{...draft,state},checkpointKeyring());
  const changed=await tx.$executeRaw`UPDATE "ZoeBuildAgentCheckpoint" SET "sourceVersion"=${sourceVersion},
    "keyId"=${sealed.keyId},nonce=${sealed.nonce},tag=${sealed.tag},ciphertext=${sealed.ciphertext},
    "contentSha256"=${sealed.contentSha256},"updatedAt"=(clock_timestamp() AT TIME ZONE 'UTC')
    WHERE "buildProjectId"=${buildProjectId} AND "userId"=${userId} AND "operationId"=${operationId}
      AND "sourceVersion"=${checkpoint.sourceVersion} AND "requestSha256"=${requestSha256}
      AND phase='verification-pending' AND "commitOutcome" IS NULL AND "contentSha256"=${checkpoint.contentSha256}`;
  if(changed!==1)throw conflict();
}

/** Explicit owner discard serializes with admission, checkpoint writes and
 * source commits. Keep the idempotency key occupied and all accounting rows.
 * Changing the digest also invalidates any in-flight reviewed save. */
export async function discardOwnedCheckpoint(input:{client:PrismaClient;userId:string;buildProjectId:string;operationId:string;checkpointSha256:string;keyring?:AiCreditResultKeyring}){
  const {client,userId,buildProjectId,operationId,checkpointSha256}=input;
  const owned=await readOwnedZoeAgentCheckpoint(input);
  if(!owned||owned.contentSha256!==checkpointSha256)return false;
  const {state}=owned.draft;
  if(state.sourceScope||state.pendingImage||state.shopifyDiscoveryBinding||state.databaseSchemaBinding||
      state.phase==="media-pending"||state.observations.some(o=>o.action==="shopify_content_approval"))return false;
  return client.$transaction(async tx=>{
    const project=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
      WHERE b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status='draft'
      FOR UPDATE OF b FOR SHARE OF c`;
    if(project.length!==1)return false;
    const active=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "BuildRun" WHERE "buildProjectId"=${buildProjectId}
      AND operation IN ('ai_edit','generate') AND status IN ('queued','running') LIMIT 1 FOR UPDATE`;
    if(active.length)return false;
    const freeKeys=[`${operationId}:edit`,`${operationId}:intent`,`${operationId}:answer`,
      ...Array.from({length:state.nextStep+1},(_,i)=>`${operationId}:edit:step:${i}`)].map(k=>generationReservationKey(userId,k,"free_generation"));
    if(await tx.aiCreditReservation.count({where:{userId,status:"reserved",OR:[
      {idempotencyKey:{startsWith:`${operationId}:`}},{idempotencyKey:{in:freeKeys}}]}}))return false;
    const count=await tx.$executeRaw`UPDATE "ZoeBuildAgentCheckpoint" SET "keyId"='discarded',"stagedFileCount"=0,
      nonce='',tag='',ciphertext='', "contentSha256"='', "updatedAt"=(clock_timestamp() AT TIME ZONE 'UTC')
      WHERE "buildProjectId"=${buildProjectId} AND "userId"=${userId} AND "operationId"=${operationId}
        AND "sourceVersion"=${owned.sourceVersion} AND "contentSha256"=${checkpointSha256} AND "commitOutcome" IS NULL`;
    return count===1;
  });
}
