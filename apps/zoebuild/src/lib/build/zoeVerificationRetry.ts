import "server-only";
import {randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import {claimZoeAgentExecution,ZoeAgentExecutionError} from "./zoeAgentExecution";
import {rebindCompatibilityCheckpoint,readOwnedZoeAgentCheckpoint,ZoeAgentCheckpointError} from "./zoeAgentCheckpointStore";
import {GENERATION_GRANT_TTL,sealGenerationGrant,type GenerationGrant,type GenerationScope} from "./zoeDurableGenerationGrant";
import {ZoeGenerationSubmissionError} from "./zoeGenerationSubmission";
import {unchangedCompatibilityRejection,obsoleteCompatibilityResult,verificationRetryDraftDigest,canRetryVerificationOnly} from "./zoeVerificationRetryPolicy";

type Input=Readonly<{userId:string;projectId:string;operationUuid:string;sourceVersion:number;sessionHash:string;funding:GenerationGrant["funding"];checkpointSha256:string;autoApplyVerified:boolean}>;
const conflict=()=>new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_CONFLICT");
/** Only an exact final verification candidate can enter this command.
 * Admission may reseal the same candidate under lock. No model is invoked. */
export async function retrySavedVerification(client:PrismaClient,input:Input){
 if(!/^[a-f0-9]{64}$/.test(input.checkpointSha256)||!/^[a-f0-9]{64}$/.test(input.sessionHash)||!Number.isSafeInteger(input.sourceVersion)||input.sourceVersion<0)throw conflict();
 const scope:GenerationScope={rowId:randomUUID(),userId:input.userId,projectId:input.projectId,sourceVersion:input.sourceVersion,operationId:requireZoeAiBillingOperationId({supplied:input.operationUuid,purpose:"edit",projectId:input.projectId})};
 const ownership=await acquireZoeGenerationOwnership(scope.projectId);if(!ownership)throw conflict();
 try{
  await ownership.check();
  const checkpoint=await readOwnedZoeAgentCheckpoint({client,userId:scope.userId,buildProjectId:scope.projectId,operationId:scope.operationId});
  if(!checkpoint||(checkpoint.sourceVersion!==scope.sourceVersion&&checkpoint.sourceVersion+1!==scope.sourceVersion)||checkpoint.contentSha256!==input.checkpointSha256||checkpoint.draft.funding!==input.funding||!canRetryVerificationOnly(checkpoint.draft.state))throw conflict();
  if(scope.sourceVersion>0&&scope.sourceVersion===checkpoint.sourceVersion&&
    unchangedCompatibilityRejection(checkpoint.draft.state))throw conflict();
  if(checkpoint.draft.savedRepair&&input.autoApplyVerified)throw conflict();
  const autoApplyVerified=scope.sourceVersion===0||input.autoApplyVerified;
  const grant=sealGenerationGrant(scope,{sessionHash:input.sessionHash,funding:input.funding,expiresAt:Date.now()+GENERATION_GRANT_TTL,recoveries:0,route:"edit",body:{resumeCheckpoint:true,baseVersion:scope.sourceVersion,autoContinue:true,autoApplyVerified,verificationOnly:true,verificationDraftSha256:verificationRetryDraftDigest(checkpoint.draft.state)}});
  await claimZoeAgentExecution({client,userId:scope.userId,buildProjectId:scope.projectId,executionId:scope.rowId,sourceVersion:scope.sourceVersion,operationId:scope.operationId,ownership,continuationRequested:true,autoApplyRequested:autoApplyVerified,continuationGrant:grant,
    ...(scope.sourceVersion!==checkpoint.sourceVersion?{readsHistoricalRevisions:true as const}:{}),
    prepareRetainedExecutionAdmission:async tx=>{
      const prior=await tx.$queryRaw<Array<{status:string;errorCode:string|null}>>`SELECT status::text AS status,"errorCode" FROM "BuildRun" WHERE "buildProjectId"=${scope.projectId} AND id<>${scope.rowId} AND operation='ai_edit' AND meta->>'kind'='zoe-agent-execution-v1' AND meta->>'userId'=${scope.userId} AND meta->>'operationId'=${scope.operationId} AND meta->>'sourceVersion'=${String(checkpoint.sourceVersion)} ORDER BY "createdAt" DESC,id DESC LIMIT 1`;
      if(prior.length!==1||!["failed","succeeded"].includes(prior[0]!.status)||prior[0]!.errorCode!==null)throw conflict();
      if(await readGenerationAuthority(tx,{userId:scope.userId,sessionHash:input.sessionHash})!=="active")throw conflict();
      const exact=await tx.$queryRaw<Array<{contentSha256:string}>>`SELECT "contentSha256" FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${scope.projectId} AND "userId"=${scope.userId} AND "operationId"=${scope.operationId} AND "sourceVersion"=${checkpoint.sourceVersion} AND phase=${checkpoint.draft.state.phase} AND "commitOutcome" IS NULL FOR UPDATE`;
      if(exact.length!==1||exact[0]!.contentSha256!==input.checkpointSha256)throw conflict();
      if(checkpoint.sourceVersion!==scope.sourceVersion||
        scope.sourceVersion>0&&!checkpoint.draft.savedRepair&&obsoleteCompatibilityResult(checkpoint.draft.state))
        await rebindCompatibilityCheckpoint(tx,{userId:scope.userId,buildProjectId:scope.projectId,operationId:scope.operationId,sourceVersion:scope.sourceVersion,checkpoint});
    }});
  return {executionId:scope.rowId,state:"accepted" as const,verificationOnly:true as const};
 }catch(error){if(error instanceof ZoeAgentExecutionError||error instanceof ZoeAgentCheckpointError)throw conflict();throw error;}finally{await ownership.close();}
}
