import {isSourceSaveWarning,type ZoeSourceSaveWarning} from "./zoeSourceSaveWarning";
import type {SourceVerificationRecord} from "./zoeVerifiedCandidateEvidence";
import type {InitialWorkerPromotionProof} from "./initialWorkerPromotion";
import type {StandalonePromotionProof} from "./standaloneVerifiedSourcePromotion";
import {createHash} from "node:crypto";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {ZoeAgentCheckpointError} from "./zoeAgentCheckpointStore";
import {readZoeRepairProvenance,type ZoeRepairProvenance} from "./zoeSavedRepairScope";
import {describeZoeActionReceipt} from "./zoeConversationV2";
import {lockZoeAgentCommitExecution,completeZoeAgentCommitExecution} from "./zoeAgentExecution";

const hex=/^[a-f0-9]{64}$/;
export type ZoeAgentCommitScope=Readonly<{ownerId:string;buildProjectId:string;operationId:string;baseVersion:number;editsSha256:string;checkpointContentSha256:string;nativeMediaApplied:boolean;executionId?:string;standalonePromotion?:StandalonePromotionProof;initialWorkerPromotion?:InitialWorkerPromotionProof;verification?:SourceVerificationRecord;sourceWarning?:ZoeSourceSaveWarning;repairProvenance?:ZoeRepairProvenance}>;
export type ZoeAgentCommitOutcome=Readonly<{format:1;sourceVersion:number;editsSha256:string;nativeMediaApplied:boolean;chatReceiptStored?:true;verification?:SourceVerificationRecord;sourceWarning?:ZoeSourceSaveWarning;repairProvenance?:ZoeRepairProvenance}>;

/** Stable identity for the one server-owned final reply in the existing chat. */
export function agentCommitChatTurnId(commit:Pick<ZoeAgentCommitScope,"ownerId"|"buildProjectId"|"operationId">):string {
  const hash=createHash("sha256").update(JSON.stringify(["agent-commit-chat-v1",commit.ownerId,commit.buildProjectId,commit.operationId])).digest("hex");
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
}
/** Hash the exact approved edit payload, including the base-file checksums.
 * Normalization is only for idempotent replay; the original source validator
 * independently verifies every edit before any first commit. */
export function agentCommitEditsDigest(edits:unknown):string|null{
  if(!Array.isArray(edits)||!edits.length)return null;
  const rows:unknown[][]=[];const paths=new Set<string>();
  for(const e of edits){
    if(!e||typeof e!=="object"||Array.isArray(e)||typeof e.path!=="string"||typeof e.content!=="string"||
      (e.create!==undefined&&typeof e.create!=="boolean")||typeof e.beforeSha256!=="string"||!hex.test(e.beforeSha256)||paths.has(e.path))return null;
    paths.add(e.path);rows.push([e.path,e.content,e.create===true,e.beforeSha256]);
  }
  rows.sort((a,b)=>String(a[0])<String(b[0])?-1:String(a[0])>String(b[0])?1:0);
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
export function assertAgentCommitScope(commit:ZoeAgentCommitScope,scope:{ownerId:string;buildProjectId:string;baseVersion:number}){
  if(commit.ownerId!==scope.ownerId||commit.buildProjectId!==scope.buildProjectId||commit.baseVersion!==scope.baseVersion||
    !commit.operationId.startsWith(`zb:edit:${scope.buildProjectId}:`)||!hex.test(commit.editsSha256)||!hex.test(commit.checkpointContentSha256))
    throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
}
/** Manual reviewed saves remain independently authorized. Only a trusted
 * server-owned automatic save supplies this execution ID; never accept it
 * from a reviewed PATCH body. */
export async function lockAgentCommitExecution(tx:Prisma.TransactionClient,commit:ZoeAgentCommitScope) {
  if(commit.sourceWarning&&(!isSourceSaveWarning(commit.sourceWarning)||commit.verification||commit.nativeMediaApplied||commit.standalonePromotion||!commit.executionId))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  if((commit.baseVersion===0&&Number(!!commit.standalonePromotion)+Number(!!commit.initialWorkerPromotion)!==1)||(commit.initialWorkerPromotion&&commit.baseVersion!==0))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  if((commit.standalonePromotion||commit.initialWorkerPromotion)&&commit.executionId===undefined)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  if(commit.executionId!==undefined)await lockZoeAgentCommitExecution(tx,{...commit,executionId:commit.executionId});
  if(commit.standalonePromotion)await (await import("./standaloneVerifiedSourcePromotion")).lockStandalonePromotionEvidence(tx,commit);
  if(commit.initialWorkerPromotion)await (await import("./initialWorkerPromotion")).lockInitialWorkerPromotionEvidence(tx,commit);
}
/** Called INSIDE the existing source transaction, after the source CAS/history
 * write. Any mismatch rolls back that transaction, including media bindings. */
export async function recordAgentCommitOutcome(tx:Prisma.TransactionClient,commit:ZoeAgentCommitScope,sourceVersion:number){
  if(sourceVersion!==commit.baseVersion+1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  if(commit.standalonePromotion)await (await import("./standaloneVerifiedSourcePromotion")).consumeStandalonePromotionEvidence(tx,commit);
  if(commit.initialWorkerPromotion)(await import("./initialWorkerPromotion")).consumeInitialWorkerPromotionEvidence(tx,commit);
  const phase=commit.standalonePromotion?"working":"proposal-ready";
  const repairProvenance=commit.repairProvenance===undefined?null:readZoeRepairProvenance(commit.repairProvenance,sourceVersion);
  if(commit.repairProvenance!==undefined&&(!repairProvenance||commit.baseVersion===0))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  const outcome:ZoeAgentCommitOutcome={format:1,sourceVersion,editsSha256:commit.editsSha256,nativeMediaApplied:commit.nativeMediaApplied,chatReceiptStored:true,...(commit.sourceWarning?{sourceWarning:commit.sourceWarning}:{}),...(commit.verification?{verification:commit.verification}:{}),...(repairProvenance?{repairProvenance}:{})};
  // The durable outcome is sufficient for exact idempotent replay. Remove the
  // now-promoted private draft and its historical failure observations in the
  // same transaction as the source write; unfinished checkpoints are never
  // touched. The retained-payload trigger recalculates storage from the empty
  // ciphertext while the content digest remains as the transaction binding.
  const count=await tx.$executeRaw`UPDATE "ZoeBuildAgentCheckpoint" SET "commitOutcome"=${JSON.stringify(outcome)}::jsonb,phase='proposal-ready',
      "stagedFileCount"=0,"keyId"='',nonce='',tag='',ciphertext='',"updatedAt"=(clock_timestamp() AT TIME ZONE 'UTC')
    WHERE "buildProjectId"=${commit.buildProjectId} AND "userId"=${commit.ownerId} AND "operationId"=${commit.operationId}
      AND "sourceVersion"=${commit.baseVersion} AND phase=${phase} AND "contentSha256"=${commit.checkpointContentSha256}
      AND "commitOutcome" IS NULL
      AND EXISTS (SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
        WHERE b.id=${commit.buildProjectId} AND b.status<>'archived' AND c."ownerId"=${commit.ownerId}
          AND c."archivedAt" IS NULL AND c."currentVersion"=${sourceVersion})`;
  if(count!==1)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");
  // Both canonical writers call this inside their source transaction. A failed
  // insert rolls back source, media bindings and the compacted checkpoint.
  // Never skip an unexpected collision or rely on the browser to write a reply.
  await tx.zoeBuildChatMessage.create({data:{buildProjectId:commit.buildProjectId,
    savedVersion:sourceVersion,clientTurnId:agentCommitChatTurnId(commit),role:"assistant",createdAt:new Date(),
    text:commit.sourceWarning?`Version ${sourceVersion} saved with warnings. Build and runtime verification not confirmed (${commit.sourceWarning.reason}). Review the preview before publishing. Your published site is unchanged.`:commit.verification?.outcome==="saved-with-warnings"&&commit.verification.runtimeSmoke?.state==="failed"
      ? `Version ${sourceVersion} saved with warnings. Build and required runtime checks passed. Browser verification is incomplete (${commit.verification.runtimeSmoke.browserDiagnostic}). ${commit.verification.runtimeSmoke.browserQuality?.missing.slice(0,3).map(m=>m.path).join(", ")??""} Review the preview before publishing. Your published site is unchanged.`
      :describeZoeActionReceipt({kind:"agent-commit-verified",sourceVersion})}});
  if(commit.executionId!==undefined)await completeZoeAgentCommitExecution(tx,{...commit,executionId:commit.executionId},sourceVersion);
}
/** Read only the outcome of the authenticated owner, even if the saved head has
 * subsequently advanced. Never mistake an unrelated newer version for success. */
export async function readOwnedAgentCommitOutcome(input:{client:PrismaClient;ownerId:string;buildProjectId:string;operationId:string}){
  const rows=await input.client.$queryRaw<Array<{baseVersion:number;currentSourceVersion:number;outcome:unknown}>>`
    SELECT d."sourceVersion" AS "baseVersion",c."currentVersion" AS "currentSourceVersion",d."commitOutcome" AS outcome
    FROM "ZoeBuildAgentCheckpoint" d JOIN "BuildProject" b ON b.id=d."buildProjectId"
    JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE d."buildProjectId"=${input.buildProjectId}
      AND d."userId"=${input.ownerId} AND d."operationId"=${input.operationId} AND c."ownerId"=${input.ownerId}
      AND c."archivedAt" IS NULL AND b.status<>'archived' AND d."commitOutcome" IS NOT NULL`;
  if(!rows.length)return null;
  const row=rows[0]!;const v=row.outcome as Partial<ZoeAgentCommitOutcome>|null;
  if(rows.length!==1||!v||v.format!==1||typeof v.sourceVersion!=="number"||!Number.isSafeInteger(row.baseVersion)||row.baseVersion<0||v.sourceVersion!==row.baseVersion+1||!Number.isSafeInteger(row.currentSourceVersion)||row.currentSourceVersion<v.sourceVersion||
    typeof v.editsSha256!=="string"||!hex.test(v.editsSha256)||typeof v.nativeMediaApplied!=="boolean"||(v.sourceWarning!==undefined&&(!isSourceSaveWarning(v.sourceWarning)||v.verification||v.nativeMediaApplied))||(v.chatReceiptStored!==undefined&&v.chatReceiptStored!==true))throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_INVALID");
  return {baseVersion:row.baseVersion,currentSourceVersion:row.currentSourceVersion,outcome:v as ZoeAgentCommitOutcome};
}
