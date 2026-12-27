import "server-only";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {isZoeOperationUuid,requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import {claimZoeAgentExecution,ZoeAgentExecutionError} from "./zoeAgentExecution";
import {readOwnedZoeAgentCheckpoint,readProviderRecoveryConsent,ZoeAgentCheckpointError,mayRebindUnsubmittedInitialMediaFunding,rebindUnsubmittedInitialMediaFunding} from "./zoeAgentCheckpointStore";
import {canUpgradeZoeAgentExistingMedia,type ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {ZOE_AGENT_MAX_NEXT_STEP} from "./zoeAgentStepBudget";
import {GENERATION_GRANT_TTL,sealGenerationGrant,type GenerationGrant,type GenerationScope} from "./zoeDurableGenerationGrant";
import {ZoeGenerationSubmissionError} from "./zoeGenerationSubmission";
import {verificationRetryDraftDigest,verificationRetryCheckpointCurrent} from "./zoeVerificationRetryPolicy";
import {hasRetainableCandidateEvidence} from "./zoeVerifiedCandidateEvidence";

export type RetainedResumeInput=Readonly<{userId:string;projectId:string;operationUuid:string;executionId:string;sourceVersion:number;sessionHash:string;funding:GenerationGrant["funding"];checkpointSha256:string;autoApplyVerified:boolean;upgradeExistingMedia:boolean;approvalOnly?:true}>;
const conflict=()=>new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_CONFLICT");
const hex=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const uuid=(value:unknown):value is string=>isZoeOperationUuid(value)&&value===value.toLowerCase();
const terminal=(row:{status:string;errorCode:string|null})=>((row.status==="failed"||row.status==="succeeded")&&row.errorCode===null)||(row.status==="canceled"&&row.errorCode==="AGENT_EXECUTION_STOP_REQUESTED");

/** A normal Resume must not turn an ordinary build-only retry into paid repair.
 * Explicit reuse of existing media is a separate, frozen owner decision. */
export function mayAdmitSavedResume(state:ZoeAgentCheckpointState,upgrade:boolean){
 if(state.sourceScope!==undefined&&state.sourceScope!=="standalone-draft")return false;
 if(upgrade)return canUpgradeZoeAgentExistingMedia(state);
 if(state.phase==="verification-pending"&&state.sourceScope===undefined)return false;
 if(state.phase==="proposal-ready")return state.stagedEdits.length>0;
 return ["working","media-pending","verification-pending"].includes(state.phase)&&Number.isSafeInteger(state.nextStep)&&state.nextStep>=0&&state.nextStep<ZOE_AGENT_MAX_NEXT_STEP;
}

export async function readRetainedResumeCommand(client:PrismaClient,scope:GenerationScope){
 const rows=await client.$queryRaw<Array<{status:string;commandHash:string}>>`SELECT r.status::text AS status,r.meta->>'retainedResumeCommandHash' AS "commandHash" FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE r.id=${scope.rowId} AND b.id=${scope.projectId} AND c."ownerId"=${scope.userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND r.operation='ai_edit' AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'userId'=${scope.userId} AND r.meta->>'operationId'=${scope.operationId} AND r.meta->>'sourceVersion'=${String(scope.sourceVersion)} AND r.meta ? 'retainedResumeCommandHash'`;
 if(rows.length===0)return null;
 if(rows.length!==1||!hex(rows[0]!.commandHash))throw conflict();
 return rows[0]!;
}

/** Same immutable command id may be reconciled after its response is lost,
 * even after the worker moves to a successor epoch or commits a new revision.
 * The returned state means admission only, not generation completion. */
export async function resumeSavedGenerationCommand(client:PrismaClient,input:RetainedResumeInput){
 if(!uuid(input.executionId)||!uuid(input.operationUuid)||input.executionId===input.operationUuid||!Number.isSafeInteger(input.sourceVersion)||input.sourceVersion<0||!hex(input.checkpointSha256)||!hex(input.sessionHash)||typeof input.autoApplyVerified!=="boolean"||typeof input.upgradeExistingMedia!=="boolean")throw conflict();
 if(input.approvalOnly!==undefined&&(input.approvalOnly!==true||!input.autoApplyVerified||input.upgradeExistingMedia||input.sourceVersion===0))throw conflict();
 const scope:GenerationScope={rowId:input.executionId,userId:input.userId,projectId:input.projectId,sourceVersion:input.sourceVersion,operationId:requireZoeAiBillingOperationId({supplied:input.operationUuid,purpose:"edit",projectId:input.projectId})};
 const autoApplyVerified=scope.sourceVersion===0||input.autoApplyVerified;
 const commandHash=createHash("sha256").update(JSON.stringify([input.approvalOnly?"approve-saved-v1":"resume-saved-v1",scope.projectId,scope.userId,scope.operationId,scope.sourceVersion,input.checkpointSha256,input.funding,autoApplyVerified,input.upgradeExistingMedia])).digest("hex");
 const accepted=()=>({executionId:scope.rowId,state:"accepted" as const});
 const replay=async()=>{const previous=await readRetainedResumeCommand(client,scope);if(!previous)return null;if(previous.commandHash!==commandHash)throw conflict();return accepted();};
 if(await readGenerationAuthority(client,{userId:scope.userId,sessionHash:input.sessionHash})!=="active")throw conflict();
 const existing=await replay();if(existing)return existing;
 const ownership=await acquireZoeGenerationOwnership(scope.projectId);
 if(!ownership)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_ACTIVE");
 try{
  await ownership.check();const priorReceipt=await replay();if(priorReceipt)return priorReceipt;
  const checkpoint=await readOwnedZoeAgentCheckpoint({client,userId:scope.userId,buildProjectId:scope.projectId,operationId:scope.operationId});
  if(!checkpoint||checkpoint.sourceVersion!==scope.sourceVersion||checkpoint.contentSha256!==input.checkpointSha256||(input.upgradeExistingMedia&&(checkpoint.draft.placementReceipt||checkpoint.draft.savedRepair))||!mayAdmitSavedResume(checkpoint.draft.state,input.upgradeExistingMedia))throw conflict();
  const fundingChanged=checkpoint.draft.funding!==input.funding;
  if(fundingChanged&&(input.approvalOnly||input.upgradeExistingMedia||!mayRebindUnsubmittedInitialMediaFunding(checkpoint,input.funding)))throw conflict();
  if(checkpoint.draft.savedRepair&&input.autoApplyVerified&&!input.approvalOnly)throw conflict();
  const approvalState=checkpoint.draft.state;
  if(input.approvalOnly&&(approvalState.phase!=="proposal-ready"||approvalState.sourceScope!==undefined||approvalState.pendingImage||approvalState.observations.at(-1)?.action==="shopify_content_approval"||(approvalState.verifiedCandidate!==undefined&&(!hasRetainableCandidateEvidence(approvalState.verifiedCandidate)||approvalState.verifiedCandidate.sourceVersion!==scope.sourceVersion||approvalState.verifiedCandidate.commitBinding.ownerId!==scope.userId||approvalState.verifiedCandidate.commitBinding.projectId!==scope.projectId))||!verificationRetryCheckpointCurrent(approvalState,verificationRetryDraftDigest(approvalState))))throw conflict();
  if(await readProviderRecoveryConsent(client,{userId:scope.userId,operationId:scope.operationId,draft:checkpoint.draft}))throw conflict();
  const grant=sealGenerationGrant(scope,{sessionHash:input.sessionHash,funding:input.funding,expiresAt:Date.now()+GENERATION_GRANT_TTL,recoveries:0,route:"edit",body:{resumeCheckpoint:true,baseVersion:scope.sourceVersion,autoContinue:true,autoApplyVerified,...(input.approvalOnly?{verificationOnly:true,verificationDraftSha256:verificationRetryDraftDigest(approvalState)}:{}),...(input.upgradeExistingMedia?{upgradeExistingMedia:true}:{})}});
  await claimZoeAgentExecution({client,userId:scope.userId,buildProjectId:scope.projectId,executionId:scope.rowId,sourceVersion:scope.sourceVersion,operationId:scope.operationId,ownership,continuationRequested:true,autoApplyRequested:autoApplyVerified,continuationGrant:grant,
    prepareRetainedExecutionAdmission:async tx=>{
      const prior=await tx.$queryRaw<Array<{status:string;errorCode:string|null}>>`SELECT status::text AS status,"errorCode" FROM "BuildRun" WHERE "buildProjectId"=${scope.projectId} AND id<>${scope.rowId} AND operation='ai_edit' AND meta->>'kind'='zoe-agent-execution-v1' AND meta->>'userId'=${scope.userId} AND meta->>'operationId'=${scope.operationId} AND meta->>'sourceVersion'=${String(scope.sourceVersion)} ORDER BY "createdAt" DESC,id DESC LIMIT 1`;
      if(prior.length!==1||!terminal(prior[0]!))throw conflict();
      if(await readGenerationAuthority(tx,{userId:scope.userId,sessionHash:input.sessionHash})!=="active")throw conflict();
      const exact=await tx.$queryRaw<Array<{contentSha256:string}>>`SELECT d."contentSha256" FROM "ZoeBuildAgentCheckpoint" d JOIN "BuildProject" b ON b.id=d."buildProjectId" WHERE d."buildProjectId"=${scope.projectId} AND d."userId"=${scope.userId} AND d."operationId"=${scope.operationId} AND d."sourceVersion"=${scope.sourceVersion} AND d."commitOutcome" IS NULL AND b."stackId"='tanstack-start-v1' FOR UPDATE OF d`;
      if(exact.length!==1||exact[0]!.contentSha256!==input.checkpointSha256)throw conflict();
      if(fundingChanged){
        const contentSha256=await rebindUnsubmittedInitialMediaFunding(tx,{userId:scope.userId,buildProjectId:scope.projectId,
          operationId:scope.operationId,checkpoint,funding:input.funding});
        const audited=await tx.$executeRaw`UPDATE "BuildRun" SET meta=jsonb_set(meta,'{retainedFundingTransition}',jsonb_build_object(
          'from','free_generation'::text,'to','paid'::text,'previousCheckpointSha256',${checkpoint.contentSha256}::text,'checkpointSha256',${contentSha256}::text))
          WHERE id=${scope.rowId} AND "buildProjectId"=${scope.projectId} AND status='running' AND "errorCode" IS NULL`;
        if(audited!==1)throw conflict();
      }
      const changed=await tx.$executeRaw`UPDATE "BuildRun" SET meta=jsonb_set(meta,'{retainedResumeCommandHash}',to_jsonb(${commandHash}::text)) WHERE id=${scope.rowId} AND "buildProjectId"=${scope.projectId} AND status='running' AND "errorCode" IS NULL`;
      if(changed!==1)throw conflict();
    }});
  return accepted();
 }catch(error){if(error instanceof ZoeAgentExecutionError||error instanceof ZoeAgentCheckpointError)throw conflict();throw error;}finally{await ownership.close();}
}
