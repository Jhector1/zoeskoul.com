import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {resolveEmailSenderSettings} from "@zoeskoul/platform-server/email/senderConfig";
import {resolveTransactionalEmailSender} from "@zoeskoul/platform-server/email/transactionalEmail";
import {GENERATION_SUBMISSION_KIND} from "./zoeGenerationSubmissionJournal";
import {INITIAL_GENERATION_KIND} from "./initialBuildGenerationAuthority";
import {requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import {sendZoeGenerationCompletionEmail,type ZoeGenerationCompletionOutcome} from "./zoeGenerationCompletionEmail";
import {generationEmailEnabled} from "./zoeGenerationEmailConfig";
import {generationEmailId,generationMailboxSha256,generationEmailOutcome,verifiedGenerationMailbox,validGenerationEmailRoot,type GenerationEmailRun} from "./zoeGenerationEmailPolicy";

const EXECUTION_KIND="zoe-agent-execution-v1";
const BATCH=8, RECHECK_MS=30_000, EXPIRE_MS=7*24*60*60_000, UNKNOWN_MS=5*60_000;
const ownerLock=(tx:Prisma.TransactionClient,projectId:string,userId:string)=>tx.$queryRaw<{id:string}[]>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${projectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status<>'archived' FOR UPDATE OF b FOR SHARE OF c`;
function mailConfigured(){return !!process.env.BREVO_API_KEY?.trim()&&!!resolveTransactionalEmailSender(resolveEmailSenderSettings("generation-completion",process.env));}
type ConsentResult="available"|"subscribed"|"unavailable"|"verify-email";
type Scope={projectId:string;userId:string;executionId:string};
type Active={id:string;operationId:string;rootExecutionId:string;lane:"execution"|"queue"};
/** A browser UUID only selects an exact admitted/queued execution; the current
 * owner, operation, root and verified recipient are always determined here. */
export async function generationEmailConsent(client:PrismaClient,scope:Scope,subscribe:boolean):Promise<ConsentResult>{
  const {projectId,userId,executionId}=scope;
  if(!/^[A-Za-z0-9_-]{1,48}$/.test(projectId)||!validGenerationEmailRoot(executionId))return "unavailable";
  return client.$transaction<ConsentResult>(async tx=>{
    if((await ownerLock(tx,projectId,userId)).length!==1)return "unavailable";
    const rows=await tx.$queryRaw<Active[]>`SELECT r.id,
      CASE WHEN r.provider=${INITIAL_GENERATION_KIND} THEN 'zb:edit:'||r."buildProjectId"||':'||(r.meta->>'operationId') ELSE r.meta->>'operationId' END AS "operationId",
      CASE WHEN r.operation='ai_edit' THEN COALESCE(r.meta->>'recoveryRoot',r.id) ELSE ${executionId} END AS "rootExecutionId",
      CASE WHEN r.operation='ai_edit' THEN 'execution' ELSE 'queue' END AS lane
      FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
      WHERE r."buildProjectId"=${projectId} AND r.meta->>'userId'=${userId} AND r."errorCode" IS NULL AND
      ((r.operation='ai_edit' AND r.status='running' AND r.meta->>'kind'=${EXECUTION_KIND} AND r.id=${executionId}) OR
       (r.operation='generate' AND r.status='queued' AND r.meta ? 'continuationGrant' AND r.provider=r.meta->>'kind' AND
        ((r.provider=${INITIAL_GENERATION_KIND} AND c."currentVersion"=0 AND COALESCE(r.meta->>'queueExecutionId',r.meta->>'operationId')=${executionId}) OR
         (r.provider=${GENERATION_SUBMISSION_KIND} AND c."currentVersion">0 AND r.meta->>'sourceVersion'=c."currentVersion"::text AND r.meta->>'operationId'=${`zb:edit:${projectId}:${executionId}`}))))
      LIMIT 2 FOR UPDATE OF r`;
    if(rows.length!==1)return "unavailable";
    const row=rows[0]!;
    const uuid=row.operationId?.slice(`zb:edit:${projectId}:`.length);
    if(!validGenerationEmailRoot(uuid)||!validGenerationEmailRoot(row.rootExecutionId)||requireZoeAiBillingOperationId({supplied:uuid,purpose:"edit",projectId})!==row.operationId)return "unavailable";
    const email=verifiedGenerationMailbox(await tx.user.findUnique({where:{id:userId},select:{email:true,emailVerified:true}}));
    if(!email)return "verify-email";
    const id=generationEmailId(userId,projectId,row.operationId,row.rootExecutionId);
    const existing=await tx.$queryRaw<{state:string}[]>`SELECT state FROM "ZoeBuildGenerationEmail" WHERE id=${id}`;
    if(existing.length)return existing[0]?.state==="pending"||existing[0]?.state==="dispatching"?"subscribed":"unavailable";
    if(!subscribe)return "available";
    // A unique logical-root ID makes refreshes, duplicate clicks and multiple
    // browser tabs idempotent. No recipient supplied by the browser is accepted.
    await tx.$executeRaw`INSERT INTO "ZoeBuildGenerationEmail" (id,"buildProjectId","userId","operationId","rootExecutionId","queueRunId","recipientSha256") VALUES (${id},${projectId},${userId},${row.operationId},${row.rootExecutionId},${row.lane==="queue"?row.id:null},${generationMailboxSha256(email)}) ON CONFLICT (id) DO NOTHING`;
    return "subscribed";
  });
}

type Pending={id:string;buildProjectId:string;userId:string;operationId:string;rootExecutionId:string;queueRunId:string|null;recipientSha256:string;createdAt:Date;state:string};
type Dispatch={id:string;email:string;projectId:string;outcome:ZoeGenerationCompletionOutcome};
/** Project lock serializes recovery and queue handoff. Never hold a database
 * transaction across provider I/O. Durable dispatching is a one-way claim;
 * unknown provider outcomes are NOT automatically retried. */
async function claim(client:PrismaClient,seed:Pick<Pending,"id"|"buildProjectId"|"userId">):Promise<Dispatch|null>{
  return client.$transaction<Dispatch|null>(async tx=>{
    const owner=await ownerLock(tx,seed.buildProjectId,seed.userId);
    const rows=await tx.$queryRaw<Pending[]>`SELECT id,"buildProjectId","userId","operationId","rootExecutionId","queueRunId","recipientSha256","createdAt",state FROM "ZoeBuildGenerationEmail" WHERE id=${seed.id} AND state='pending' AND "nextCheckAt"<=CURRENT_TIMESTAMP FOR UPDATE`;
    const row=rows[0];if(!row)return null;
    const terminal=async(state:"skipped"|"expired")=>{await tx.$executeRaw`UPDATE "ZoeBuildGenerationEmail" SET state=${state},"completedAt"=CURRENT_TIMESTAMP WHERE id=${row.id} AND state='pending'`;return null;};
    if(owner.length!==1||row.buildProjectId!==seed.buildProjectId||row.userId!==seed.userId)return terminal("skipped");
    if(Date.now()-row.createdAt.getTime()>EXPIRE_MS)return terminal("expired");
    const email=verifiedGenerationMailbox(await tx.user.findUnique({where:{id:row.userId},select:{email:true,emailVerified:true}}));
    if(!email||generationMailboxSha256(email)!==row.recipientSha256)return terminal("skipped");
    const runs=await tx.$queryRaw<GenerationEmailRun[]>`SELECT r.id,r.status::text AS status,r."errorCode",r."completedAt",(r.meta ? 'continuationGrant') AS continuation,
      CASE WHEN r.operation='generate' THEN 'queue' WHEN r.meta->>'operationId' IS NULL THEN 'stop' ELSE 'execution' END AS lane
      FROM "BuildRun" r WHERE r."buildProjectId"=${row.buildProjectId} AND r.meta->>'userId'=${row.userId} AND
      ((r.operation='ai_edit' AND r.meta->>'kind'=${EXECUTION_KIND} AND r.meta->>'operationId'=${row.operationId} AND COALESCE(r.meta->>'recoveryRoot',r.id)=${row.rootExecutionId}) OR
       (r.operation='ai_edit' AND r.id=${row.rootExecutionId} AND r.meta->>'kind'=${EXECUTION_KIND} AND r.meta->>'operationId' IS NULL AND r.status='canceled' AND r."errorCode"='AGENT_EXECUTION_STOP_REQUESTED') OR
       (r.operation='generate' AND r.id=${row.queueRunId} AND r.provider=r.meta->>'kind' AND
         ((r.provider=${GENERATION_SUBMISSION_KIND} AND r.meta->>'operationId'=${row.operationId}) OR
          (r.provider=${INITIAL_GENERATION_KIND} AND 'zb:edit:'||r."buildProjectId"||':'||(r.meta->>'operationId')=${row.operationId} AND COALESCE(r.meta->>'queueExecutionId',r.meta->>'operationId')=${row.rootExecutionId}))))
      LIMIT 101`;
    const outcome=generationEmailOutcome(runs);
    if(!outcome){await tx.$executeRaw`UPDATE "ZoeBuildGenerationEmail" SET "nextCheckAt"=${new Date(Date.now()+RECHECK_MS)} WHERE id=${row.id} AND state='pending'`;return null;}
    const changed=await tx.$executeRaw`UPDATE "ZoeBuildGenerationEmail" SET state='dispatching',outcome=${outcome},"claimedAt"=CURRENT_TIMESTAMP WHERE id=${row.id} AND state='pending'`;
    return changed===1?{id:row.id,email,projectId:row.buildProjectId,outcome}:null;
  });
}

/** A bounded, isolated lane of the existing generation worker. No mail if the
 * server feature is disabled or the canonical sender is unconfigured. */
export async function advanceDueGenerationEmails(client:PrismaClient){
  if(!generationEmailEnabled()||!mailConfigured())return;
  await client.$executeRaw`UPDATE "ZoeBuildGenerationEmail" SET state='unknown',"completedAt"=CURRENT_TIMESTAMP WHERE state='dispatching' AND "claimedAt"<${new Date(Date.now()-UNKNOWN_MS)}`;
  const due=await client.$queryRaw<Pick<Pending,"id"|"buildProjectId"|"userId">[]>`SELECT id,"buildProjectId","userId" FROM "ZoeBuildGenerationEmail" WHERE state='pending' AND "nextCheckAt"<=CURRENT_TIMESTAMP ORDER BY "nextCheckAt",id LIMIT ${BATCH}`;
  // At most one external dispatch at a time. Keep the worker's other lanes free.
  for(const seed of due){
    const d=await claim(client,seed);if(!d)continue;
    let accepted=false;
    try{accepted=(await sendZoeGenerationCompletionEmail({verifiedEmail:d.email,projectId:d.projectId,outcome:d.outcome})).delivered;}catch{/* uncertain provider receipt; never replay */}
    await client.$executeRaw`UPDATE "ZoeBuildGenerationEmail" SET state=${accepted?"accepted":"unknown"},"completedAt"=CURRENT_TIMESTAMP WHERE id=${d.id} AND state='dispatching'`;
    // One dispatch per tick bounds shutdown time even with slow providers.
    break;
  }
}
