import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import type {VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {checkZoeAgentExecution} from "./zoeAgentExecution";
import {readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import {bindStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {approvedStandaloneMigrationAttempt,resolveStandaloneRecoveryGeneration} from "./zoeStandaloneDraftAuthority";
import {runtimeVerificationPlan} from "./standaloneVerificationRuntimeJournal";

/** Resolve the plan from the unique running owner task and encrypted checkpoint.
 * A plan is not a credential grant. The authority must also validate allocation,
 * migration evidence, role, expiry, and the runtime journal before use. */
export async function resolveActiveStandaloneRuntimePlan(client:PrismaClient,scope:Omit<VerificationDatabaseScope,"attemptId">,env:Readonly<Record<string,string|undefined>>=process.env){
 try{
  const rows=await client.$queryRaw<Array<{id:string;operationId:string}>>`SELECT r.id,r.meta->>'operationId' AS "operationId" FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE b.id=${scope.projectId} AND c."ownerId"=${scope.ownerId} AND c."archivedAt" IS NULL AND b.status='draft' AND c."currentVersion"=${scope.sourceVersion}
    AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'userId'=${scope.ownerId} AND r.meta->>'sourceVersion'=${String(scope.sourceVersion)} LIMIT 2`;
  if(rows.length!==1)return null;
  const row=rows[0]!;
  if(typeof row.operationId!=="string"||!row.operationId.startsWith(`zb:edit:${scope.projectId}:`))return null;
  if(scope.sourceVersion===0&&!await (await import("./initialWorkspaceAuthority")).readActiveInitialWorkspaceExecution(client,{ownerId:scope.ownerId,buildProjectId:scope.projectId,operationId:row.operationId,executionId:row.id}))return null;
  const execution={client,userId:scope.ownerId,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,executionId:row.id,operationId:row.operationId};
  await checkZoeAgentExecution(execution);
  const checkpoint=await readOwnedZoeAgentCheckpoint(execution);
  if(!checkpoint||checkpoint.sourceVersion!==scope.sourceVersion||(checkpoint.draft.funding!=="paid"&&checkpoint.draft.funding!=="free_generation"))return null;
  const bound=bindStandaloneDraftVerificationPlan(checkpoint.draft.state,scope.snapshotSha256);
  if(!bound)return null;
  const recoveryGeneration=await resolveStandaloneRecoveryGeneration(client,{...scope,operationId:row.operationId},bound,env);
  const attemptId=approvedStandaloneMigrationAttempt({...scope,requested:true,resume:true,planAttemptSha256:bound.planAttemptSha256,recoveryGeneration},env);
  if(!attemptId)return null;
  const plan=runtimeVerificationPlan(bound.plan,bound.commerceRequired);
  await checkZoeAgentExecution(execution);
  return Object.freeze({attemptId,executionId:row.id,operationId:row.operationId,checkpointSha256:checkpoint.contentSha256,plan});
 }catch{return null;}
}

export async function readActiveStandaloneRuntimePlan(client:PrismaClient,scope:VerificationDatabaseScope,env:Readonly<Record<string,string|undefined>>=process.env){
 const active=await resolveActiveStandaloneRuntimePlan(client,scope,env);
 return active?.attemptId===scope.attemptId?active:null;
}
