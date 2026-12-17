import {createHash} from "node:crypto";
import type {Prisma} from "@zoeskoul/db";
import type {GenerationScope} from "./zoeDurableGenerationGrant";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
export const GENERATION_SUBMISSION_KIND="zoebuild-generation-submission-v1";
export function generationSubmissionRowId(userId:string,projectId:string,operationId:string){return `zb-submit:${createHash("sha256").update(JSON.stringify([userId,projectId,operationId])).digest("hex")}`;}
/** Only inside the existing project-locked execution-claim transaction.
 * A successful consumption records handoff, NOT successful generation. */
export async function consumeGenerationSubmission(tx:Prisma.TransactionClient,scope:GenerationScope){
  if(scope.rowId!==generationSubmissionRowId(scope.userId,scope.projectId,scope.operationId)||scope.sourceVersion<1)return false;
  const count=await tx.$executeRaw`UPDATE "BuildRun" SET status='succeeded',"completedAt"=clock_timestamp() AT TIME ZONE 'UTC',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC',meta=meta-'continuationGrant'-'recoveryNextAt'-'recoveryProbes',summary='Submitted request admitted to the metered execution journal' WHERE id=${scope.rowId} AND "buildProjectId"=${scope.projectId} AND operation='generate' AND provider=${GENERATION_SUBMISSION_KIND} AND status='queued' AND "errorCode" IS NULL AND meta->>'kind'=${GENERATION_SUBMISSION_KIND} AND meta->>'userId'=${scope.userId} AND meta->>'operationId'=${scope.operationId} AND meta->>'sourceVersion'=${String(scope.sourceVersion)} AND meta ? 'continuationGrant'`;
  return count===1;
}

/** Called in the same owner-locked transaction that terminates a still-queued
 * command. The original immutable user turn chooses its historical chat scope;
 * a newer head must never receive an old queue's failure as a new response. */
export async function appendGenerationSubmissionTerminalReply(tx:Prisma.TransactionClient,scope:GenerationScope,clientTurnId:unknown,stopped:boolean){
  if(scope.rowId!==generationSubmissionRowId(scope.userId,scope.projectId,scope.operationId)||scope.sourceVersion<1||!isZoeOperationUuid(clientTurnId))return false;
  const original=await tx.zoeBuildChatMessage.findUnique({where:{buildProjectId_clientTurnId:{buildProjectId:scope.projectId,clientTurnId}},select:{role:true,savedVersion:true}});
  if(!original||original.role!=="user"||!Number.isSafeInteger(original.savedVersion)||original.savedVersion<0)return false;
  const hash=createHash("sha256").update(JSON.stringify(["generation-submission-terminal-v1",scope.rowId])).digest("hex");
  const replyId=`${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
  const text=stopped?"This submitted instruction was stopped before worker admission. Your saved application is unchanged by this command.":"The independent worker could not admit this submitted instruction. No model step was started for this queued command. Review your saved source and account authorization before submitting again.";
  const inserted=await tx.zoeBuildChatMessage.createMany({data:[{buildProjectId:scope.projectId,clientTurnId:replyId,savedVersion:original.savedVersion,role:"assistant",text}],skipDuplicates:true});
  return inserted.count===1;
}
