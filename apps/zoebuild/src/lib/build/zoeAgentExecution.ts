import {consumeGenerationSubmission,GENERATION_SUBMISSION_KIND} from "./zoeGenerationSubmissionJournal";
import {parseConnectorHandoff,type ConnectorHandoff} from "../integrations/connectorAuthorizationContract";
import type {ZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import type {SealedGenerationGrant} from "./zoeDurableGenerationGrant";
import {requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import { Prisma, type PrismaClient } from "@zoeskoul/db";
import { isZoeOperationUuid } from "./aiBillingOperationIdentity";
import {createHash} from "node:crypto";
import {scopeForCodeProject} from "./zoeVersionChatScope";
import {canAdvanceZoeWorkerProgress,canCompleteZoeChatActivity,parseZoeChatActivity,type ZoeChatActivity} from "./zoeChatActivity";
import {parseZoeChatSubmission,readZoeStoredAssistantReply} from "./zoeChatHistoryContract";

/** Reuse the existing BuildRun lifecycle. A short owner/project row lock
 * serializes admission and Stop; no transaction remains open during AI/Runner IO.
 * A running row is never stolen on a wall-clock timeout. Unknown outcomes fail
 * closed until reconciled, rather than risking concurrent paid execution. */
const KIND = "zoe-agent-execution-v1";
const STOP = "AGENT_EXECUTION_STOP_REQUESTED";
export class ZoeAgentExecutionError extends Error {
  constructor(readonly code: "AGENT_EXECUTION_ACTIVE" | "AGENT_EXECUTION_STOPPED" | "AGENT_EXECUTION_SCOPE_CHANGED") {super(code);this.name="ZoeAgentExecutionError";}
}
type Scope = Readonly<{client:PrismaClient; userId:string; buildProjectId:string; executionId:string}>;
/** Read-only exact execution fence shared by agent IO and standalone preparation.
 * It is not a source-save lock, funding admission, or authorization to create a run. */
export async function checkZoeAgentExecution(scope:Scope & {sourceVersion:number;operationId:string}):Promise<void> {
  const {client,userId,buildProjectId,executionId,sourceVersion,operationId}=scope;
  if(!isZoeOperationUuid(executionId))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  const active=await client.$queryRaw<Array<{errorCode:string|null}>>`SELECT r."errorCode" FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE r.id=${executionId} AND b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND c."currentVersion"=${sourceVersion}
    AND r.operation='ai_edit' AND r.status='running' AND r.meta->>'kind'=${KIND} AND r.meta->>'userId'=${userId} AND r.meta->>'operationId'=${operationId} AND r.meta->>'sourceVersion'=${String(sourceVersion)}`;
  if(active.length!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  if(active[0]!.errorCode===STOP)throw new ZoeAgentExecutionError("AGENT_EXECUTION_STOPPED");
  if(active[0]!.errorCode!==null)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
}
export async function claimZoeAgentExecution(scope:Scope & {sourceVersion:number; operationId:string;supportActor?:import("./quickSupport").QuickSupportActor;continuationRequested?:boolean;autoApplyRequested?:boolean;ownership?:ZoeGenerationOwnership;supervisorOwned?:boolean;continuationGrant?:SealedGenerationGrant;recoveryOf?:string;queueOf?:string;readsHistoricalRevisions?:true;prepareRetainedExecutionAdmission?:(tx:Prisma.TransactionClient)=>Promise<void>;connectorHandoff?:ConnectorHandoff;initialGeneration?:Readonly<{operationId:string;prompt:string;funding?:"paid"|"free_generation"}>}) {
  const {client,userId,buildProjectId,executionId,sourceVersion,operationId}=scope;
  let recoveryRoot=executionId;
  try{
  if(!isZoeOperationUuid(executionId)||scope.ownership&&scope.ownership.projectId!==buildProjectId||scope.recoveryOf&&(!scope.ownership||!scope.continuationGrant||!isZoeOperationUuid(scope.recoveryOf)))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  if(scope.prepareRetainedExecutionAdmission&&(!scope.ownership||scope.supervisorOwned||scope.recoveryOf||scope.queueOf||scope.initialGeneration||scope.connectorHandoff||!scope.continuationRequested||!scope.continuationGrant))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  await scope.ownership?.check();
  await client.$transaction(async tx=>{
    const owner=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
      WHERE b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND c."currentVersion"=${sourceVersion} FOR UPDATE OF b FOR SHARE OF c`;
    if(owner.length!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    const existing=await tx.buildRun.findUnique({where:{id:executionId},select:{buildProjectId:true,status:true,meta:true}});
    if(existing)throw new ZoeAgentExecutionError(existing.buildProjectId===buildProjectId && existing.status==="canceled" ? "AGENT_EXECUTION_STOPPED":"AGENT_EXECUTION_ACTIVE");
    // Recovery replaces an orphan's exact execution epoch only while holding
    // the dedicated database session ownership. No age/timeout steals a row.
    if(scope.recoveryOf){
      await scope.ownership!.check();
      const prior=await tx.buildRun.findUnique({where:{id:scope.recoveryOf},select:{meta:true}});
      const priorMeta=prior?.meta;
      if(!priorMeta||typeof priorMeta!=="object"||Array.isArray(priorMeta))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
      recoveryRoot=isZoeOperationUuid(priorMeta.recoveryRoot)?priorMeta.recoveryRoot:scope.recoveryOf;
      const retired=await tx.$executeRaw`UPDATE "BuildRun" SET status='failed',"completedAt"=clock_timestamp() AT TIME ZONE 'UTC',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC',meta=meta-'continuationGrant'-'recoveryNextAt'-'recoveryProbes',"errorCode"='AGENT_EXECUTION_RECONSTRUCTED'
        WHERE id=${scope.recoveryOf} AND "buildProjectId"=${buildProjectId} AND operation='ai_edit' AND status='running' AND "errorCode" IS NULL AND meta->>'kind'=${KIND} AND meta->>'userId'=${userId} AND meta->>'operationId'=${operationId} AND meta->>'sourceVersion'=${String(sourceVersion)} AND meta->>'continuationRequested'='true' AND meta ? 'continuationGrant'`;
      if(retired!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    }
    const active=await tx.buildRun.findFirst({where:{buildProjectId,operation:"ai_edit",status:"running",meta:{path:["kind"],equals:KIND}},select:{id:true}});
    if(active)throw new ZoeAgentExecutionError("AGENT_EXECUTION_ACTIVE");
    const queued=await tx.buildRun.findFirst({where:{buildProjectId,operation:"generate",provider:GENERATION_SUBMISSION_KIND,status:"queued"},select:{id:true}});
    if(scope.queueOf){
      if(!scope.supervisorOwned||!scope.ownership||!scope.continuationGrant||scope.recoveryOf||scope.initialGeneration||!scope.continuationRequested||queued?.id!==scope.queueOf||!await consumeGenerationSubmission(tx,{rowId:scope.queueOf,userId,projectId:buildProjectId,operationId,sourceVersion}))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    }else if(queued)throw new ZoeAgentExecutionError("AGENT_EXECUTION_ACTIVE");
    if(sourceVersion===0&&!scope.initialGeneration){
      // A resumed initial task must be the original consumed request AND have
      // a retained checkpoint. Never grant a new paid edit against a zero head.
      const {initialOperationAuthorized,initialWorkspaceWhere}=await import("./initialWorkspaceAuthority");
      const row=await tx.codeProject.findFirst({where:initialWorkspaceWhere({ownerId:userId,buildProjectId}),select:{creationRequestKey:true}});
      if(!await initialOperationAuthorized(tx,{ownerId:userId,buildProjectId,operationId},row?.creationRequestKey))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
      const checkpoint=await tx.zoeBuildAgentCheckpoint.findFirst({where:{buildProjectId,userId,operationId,sourceVersion:0,commitOutcome:{equals:Prisma.DbNull}},select:{operationId:true}});
      if(!checkpoint)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    }
    if(scope.initialGeneration){
      const initial=scope.initialGeneration;
      const {consumeQueuedInitialBuildGeneration,readRecoverableInitialBuildGeneration}=await import("./initialBuildGenerationAuthority");
      if(sourceVersion!==0||!scope.continuationRequested||
        requireZoeAiBillingOperationId({supplied:initial.operationId,purpose:"edit",projectId:buildProjectId})!==operationId)
        throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
      const launchScope={ownerId:userId,buildProjectId,operationId:initial.operationId};
      const consumed=await consumeQueuedInitialBuildGeneration(tx,{...launchScope,prompt:initial.prompt,executionId});
      if(!consumed&&(!initial.funding||(await readRecoverableInitialBuildGeneration(tx,{...launchScope,funding:initial.funding}))?.prompt!==initial.prompt))
        throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    }
    if(scope.connectorHandoff&&(!scope.recoveryOf||!parseConnectorHandoff(scope.connectorHandoff)))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    // sourceVersion is recorded in coordination metadata, not as a saved
    // revision reference; temporary runs must not pin source history.
    await tx.buildRun.create({data:{id:executionId,buildProjectId,operation:"ai_edit",status:"running",startedAt:new Date(),createdAt:new Date(),meta:{kind:KIND,userId,operationId,sourceVersion,...(scope.initialGeneration?.funding?{initialFunding:scope.initialGeneration.funding,initialHandoffStarted:false,initialCheckpointFence:1}:{}),...(scope.connectorHandoff?{connectorHandoff:JSON.parse(JSON.stringify(scope.connectorHandoff))}: {}),...(scope.continuationRequested?{continuationRequested:true,autoApplyRequested:scope.autoApplyRequested===true}:{}),...(scope.continuationGrant?{continuationGrant:scope.continuationGrant,recoveryRoot}:{})}}});
    if(scope.prepareRetainedExecutionAdmission){await scope.ownership!.check();await scope.prepareRetainedExecutionAdmission(tx);await scope.ownership!.check();}
  // A compatibility rebase reads two immutable revision manifests and
  // their variant pins. Keep them in one snapshot under the head lock.
  },{isolationLevel:scope.readsHistoricalRevisions?"RepeatableRead":"ReadCommitted"});
  }catch(error){if(!scope.supervisorOwned)await scope.ownership?.close();throw error;}
  async function appendChatRow(clientTurnId:string,role:"activity"|"assistant",text:string,activity?:ZoeChatActivity,waitForAuthorization?:ConnectorHandoff) {
      return client.$transaction(tx=>appendChatRowInTransaction(tx,sourceVersion,clientTurnId,role,text,activity,waitForAuthorization),{isolationLevel:"ReadCommitted"});
  }
  async function appendChatRowInTransaction(tx:Prisma.TransactionClient,head:number,clientTurnId:string,role:"activity"|"assistant",text:string,activity?:ZoeChatActivity,waitForAuthorization?:ConnectorHandoff){
        const rows=await tx.$queryRaw<Array<{currentVersion:number;meta:unknown}>>`SELECT c."currentVersion",c.meta FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
          WHERE b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND c."currentVersion"=${head} FOR SHARE OF b,c`;
        if(rows.length!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
        const run=await tx.$queryRaw<Array<{id:string}>>`SELECT r.id FROM "BuildRun" r WHERE r.id=${executionId} AND r."buildProjectId"=${buildProjectId} AND r.status='running' AND r.meta->>'kind'=${KIND} AND r.meta->>'userId'=${userId} AND r.meta->>'operationId'=${operationId} AND r.meta->>'sourceVersion'=${String(sourceVersion)} FOR UPDATE OF r`;
        if(run.length!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
        if(waitForAuthorization){
          const changed=await tx.$executeRaw`UPDATE "BuildRun" SET meta=meta||${JSON.stringify({connectorHandoff:waitForAuthorization,progressStage:"waiting-authorization"})}::jsonb WHERE id=${executionId} AND "buildProjectId"=${buildProjectId} AND status='running' AND "errorCode" IS NULL AND meta ? 'continuationGrant' AND COALESCE(meta->>'initialHandoffStarted','false')='false'`;
          if(changed!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
        }
        const scope=scopeForCodeProject(rows[0]!.currentVersion,rows[0]!.meta);
        const where={buildProjectId_clientTurnId:{buildProjectId,clientTurnId}};
        const inserted=await tx.zoeBuildChatMessage.createMany({data:[{buildProjectId,clientTurnId,savedVersion:scope.savedVersion,role,text,createdAt:new Date()}],skipDuplicates:true});
        // A committed event and its change token are indivisible. Replaying
        // identical content does not advance the token or alter chat order.
        const advance=async()=>{
          const changed=await tx.$executeRaw`UPDATE "BuildRun" SET meta=jsonb_set(meta,'{progressRevision}',to_jsonb(COALESCE((meta->>'progressRevision')::bigint,0)+1)), "updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${executionId} AND "buildProjectId"=${buildProjectId} AND status='running'`;
          if(changed!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
        };
        // createMany already confirms that this exact immutable row was inserted.
        // Keep the revision increment in the same transaction, but avoid a
        // redundant read-back on the common new-event path. Conflicts/replays
        // still read and validate the stored row before any update.
        if(inserted.count===1){
          await advance();
          return {clientTurnId,role,text,savedVersion:scope.savedVersion};
        }
        if(inserted.count!==0)throw Error("AGENT_ACTIVITY_CONFLICT");
        const existing=await tx.zoeBuildChatMessage.findUnique({where,select:{clientTurnId:true,role:true,text:true,savedVersion:true}});
        if(!existing||existing.role!==role||existing.savedVersion!==scope.savedVersion)throw Error("AGENT_ACTIVITY_CONFLICT");
        if(existing.text===text)return existing;
        if(role!=="activity"||!activity)throw Error("AGENT_REPLY_CONFLICT");
        const prior=parseZoeChatActivity(JSON.parse(existing.text));
        if(prior&&(canCompleteZoeChatActivity(prior,activity)||canAdvanceZoeWorkerProgress(prior,activity))){
          const changed=await tx.zoeBuildChatMessage.updateMany({where:{buildProjectId,clientTurnId,role:"activity",text:existing.text},data:{text}});
          if(changed.count!==1)throw Error("AGENT_ACTIVITY_CONFLICT");
          await advance();return {...existing,text};
        }
        // A replay never rewrites previously recorded commentary or completed timing.
        throw Error("AGENT_ACTIVITY_CONFLICT");
  }
  const answerTurnId=()=>{
    const hash=createHash("sha256").update(JSON.stringify(["agent-answer-v1",buildProjectId,userId,operationId])).digest("hex");
    return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
  };
  return {
    async readInitialAnswer(){
      if(sourceVersion!==0||!scope.initialGeneration)return null;
      await scope.ownership?.check();
      await checkZoeAgentExecution({client,userId,buildProjectId,executionId,sourceVersion,operationId});
      const row=await client.zoeBuildChatMessage.findUnique({where:{buildProjectId_clientTurnId:{buildProjectId,clientTurnId:answerTurnId()}},select:{clientTurnId:true,role:true,text:true,savedVersion:true}});
      return row?.savedVersion===0?readZoeStoredAssistantReply(row):null;
    },
    /** Short owner/execution/source-bound append to the existing chat table.
     * IDs are retry-stable; only this server path can write the activity role. */
    async appendActivity(key:string,activity:ZoeChatActivity) {
      const checked=parseZoeChatActivity(activity);
      if(!checked||!key||key.length>256)throw Error("AGENT_ACTIVITY_INVALID");
      const hash=createHash("sha256").update(JSON.stringify([buildProjectId,userId,operationId,executionId,key])).digest("hex");
      const clientTurnId=`${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
      return appendChatRow(clientTurnId,"activity",JSON.stringify(checked),checked);
    },
    /** Identical proposal replies share one logical turn across worker epochs.
     * A changed candidate, new verification result or ordinary reply remains distinct. */
    async appendReply(text:string,waitForAuthorization?:ConnectorHandoff,proposalDigest?:string) {
      if(waitForAuthorization&&(!parseConnectorHandoff(waitForAuthorization)||!scope.continuationGrant))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
      const identity=proposalDigest
        ? ["agent-proposal-v1",buildProjectId,userId,operationId,sourceVersion,proposalDigest,text]
        : ["agent-terminal-reply-v1",buildProjectId,userId,operationId,executionId];
      const hash=createHash("sha256").update(JSON.stringify(identity)).digest("hex");
      const clientTurnId=`${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
      if(!parseZoeChatSubmission({clientTurnId,role:"assistant",text}))throw Error("AGENT_REPLY_INVALID");
      const row=readZoeStoredAssistantReply(await appendChatRow(clientTurnId,"assistant",text,undefined,waitForAuthorization));
      if(!row)throw Error("AGENT_REPLY_INVALID");
      return row;
    },
    /** A settled informational answer belongs to the logical operation, not
     * its reconstructed worker epoch. Replaying an identical answer cannot
     * insert a second chat row after a worker crash. */
    async appendAnswer(text:string){
      const clientTurnId=answerTurnId();
      if(!parseZoeChatSubmission({clientTurnId,role:"assistant",text}))throw Error("AGENT_REPLY_INVALID");
      const row=readZoeStoredAssistantReply(await appendChatRow(clientTurnId,"assistant",text));
      if(!row)throw Error("AGENT_REPLY_INVALID");
      return row;
    },
    async commitDatabaseRecordCommand(command:import("./zoeDatabaseRecordCommand").ZoeDatabaseRecordCommand,authorize:()=>Promise<void>){
      if(!scope.ownership||!scope.continuationGrant||sourceVersion<=0)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
      const {executeDurableDatabaseRecordCommand}=await import("./zoeDatabaseRecordCommandJournal");
      return executeDurableDatabaseRecordCommand(client,{ownerId:userId,buildProjectId,operationId,baseVersion:sourceVersion,executionId},recoveryRoot,command,authorize,!!scope.recoveryOf);
    },
    async commitProjectFileCommand(command:import("./zoeProjectFileCommandContract").ExplicitProjectFileCommand){
      if(!scope.ownership||!scope.continuationGrant||sourceVersion<=0)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
      const {commitDurableProjectFileCommand}=await import("./zoeProjectFileCommands");
      const execution={ownerId:userId,buildProjectId,operationId,baseVersion:sourceVersion,executionId};
      // This intent is the entire quoted owner request. Only this terminal
      // answer path finishes the epoch. Tool receipts never consume a draft.
      const clientTurnId=answerTurnId();
      let reply:ReturnType<typeof readZoeStoredAssistantReply>=null;
      const text=await commitDurableProjectFileCommand(client,execution,recoveryRoot,command,()=>scope.ownership!.check(),async(tx,text,head)=>{
        reply=readZoeStoredAssistantReply(await appendChatRowInTransaction(tx,head,clientTurnId,"assistant",text));
        if(!reply)throw Error("AGENT_REPLY_INVALID");
        await finishLockedExecution(tx,execution,head);
      },scope.supportActor);
      const saved=reply??readZoeStoredAssistantReply(await client.zoeBuildChatMessage.findUnique({where:{buildProjectId_clientTurnId:{buildProjectId,clientTurnId}}}));
      if(!saved||saved.text!==text)throw Error("AGENT_REPLY_INVALID");
      return saved;
    },
    async releaseWaitingOwnership(){await scope.ownership?.close();},
    async markInitialHandoff() {
      if(sourceVersion!==0||!scope.initialGeneration?.funding)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
      const changed=await client.$executeRaw`UPDATE "BuildRun" SET meta=jsonb_set(meta,'{initialHandoffStarted}','true'::jsonb),"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${executionId} AND "buildProjectId"=${buildProjectId} AND status='running' AND "errorCode" IS NULL AND meta->>'kind'=${KIND} AND meta->>'userId'=${userId} AND meta->>'operationId'=${operationId} AND meta->>'initialHandoffStarted'='false'`;
      if(changed!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    },
    async markSaving(saveGrant?:SealedGenerationGrant) {
      // The actual reviewed-save boundary, not an elapsed-time guess. No
      // source mutation is performed by this progress update.
      const changed=await client.$executeRaw`UPDATE "BuildRun" r SET meta=jsonb_set(r.meta,'{progressStage}','"saving"'::jsonb)||${JSON.stringify(saveGrant?{continuationGrant:saveGrant}:{})}::jsonb, "updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
        WHERE r.id=${executionId} AND r."buildProjectId"=${buildProjectId} AND r.status='running' AND r."errorCode" IS NULL
        AND r.meta->>'kind'=${KIND} AND r.meta->>'userId'=${userId} AND r.meta->>'operationId'=${operationId}
        AND EXISTS (SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND c."currentVersion"=${sourceVersion})`;
      if(changed!==1){await this.check();throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");}
    },
    async markVerificationRecovery() {
      // This is presentation/reconciliation state only. The encrypted
      // checkpoint remains the retry authority and carries exact attempt time.
      const changed=await client.$executeRaw`UPDATE "BuildRun" r SET meta=jsonb_set(r.meta,'{progressStage}','"recovering-verification"'::jsonb), "updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
        WHERE r.id=${executionId} AND r."buildProjectId"=${buildProjectId} AND r.status='running' AND r."errorCode" IS NULL
        AND r.meta->>'kind'=${KIND} AND r.meta->>'userId'=${userId} AND r.meta->>'operationId'=${operationId}
        AND EXISTS (SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND c."currentVersion"=${sourceVersion})`;
      if(changed!==1){await this.check();throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");}
    },
    async clearVerificationRecovery() {
      // Presentation only: the caller has already persisted the exact
      // checkpoint transition out of verification-pending. Do not clear
      // another execution's status or a concurrent saving/authorization stage.
      await this.check();
      await client.$executeRaw`UPDATE "BuildRun" r SET meta=r.meta-'progressStage', "updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
        WHERE r.id=${executionId} AND r."buildProjectId"=${buildProjectId} AND r.status='running' AND r."errorCode" IS NULL
        AND r.meta->>'kind'=${KIND} AND r.meta->>'userId'=${userId} AND r.meta->>'operationId'=${operationId} AND r.meta->>'sourceVersion'=${String(sourceVersion)}
        AND r.meta->>'progressStage'='recovering-verification'
        AND EXISTS (SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND c."currentVersion"=${sourceVersion})`;
    },
    async check() {
      try{await scope.ownership?.check();}catch{throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");}
      await checkZoeAgentExecution({client,userId,buildProjectId,executionId,operationId,sourceVersion});
    },
    async finish(succeeded:boolean, stopped=false, authorityUnavailable=false, recoveryPending=false) {
      // Single atomic transition: concurrent Stop cannot be overwritten by a
      // successful finish. No provider receipt or checkpoint is ever released here.
      try{
        // If the ownership connection was lost, leave this exact epoch for
        // reconciliation. Do not turn an uncertain interruption into a normal
        // terminal failure or revoke the retained continuation grant.
        await scope.ownership?.check();
        if((authorityUnavailable||recoveryPending)&&!stopped&&!succeeded&&scope.continuationGrant){
          const retained=await client.$executeRaw`UPDATE "BuildRun" SET meta=jsonb_set(meta,'{recoveryNextAt}',to_jsonb(${String(Date.now()+15000)}::bigint)),"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
            WHERE id=${executionId} AND "buildProjectId"=${buildProjectId} AND status='running' AND "errorCode" IS NULL AND meta->>'kind'=${KIND} AND meta ? 'continuationGrant'`;
          if(retained===1)return;
        }
        await client.$executeRaw`UPDATE "BuildRun" SET status=CASE WHEN "errorCode"=${STOP} OR ${stopped} THEN 'canceled'::"BuildRunStatus" WHEN ${succeeded} THEN 'succeeded'::"BuildRunStatus" ELSE 'failed'::"BuildRunStatus" END,
          meta=meta-'continuationGrant'-'recoveryNextAt'-'recoveryProbes',"completedAt"=clock_timestamp() AT TIME ZONE 'UTC',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${executionId} AND "buildProjectId"=${buildProjectId} AND status='running' AND meta->>'kind'=${KIND}`;
      }finally{await scope.ownership?.close();}
    },
  };
}

/** Trusted server-only binding for an automatic save of an admitted execution.
 * The source writers acquire this fence INSIDE their existing transaction,
 * before changing source. Stop and admission take the same project lock first.
 * No locks are held during provider, Worker or object-store IO. */
export type ZoeAgentCommitExecutionScope=Readonly<{ownerId:string;buildProjectId:string;operationId:string;baseVersion:number;executionId:string}>;
export async function lockZoeAgentCommitExecution(tx:Prisma.TransactionClient,scope:ZoeAgentCommitExecutionScope,fileRoot?:string) {
  const {ownerId,buildProjectId,operationId,baseVersion,executionId}=scope;
  if(!isZoeOperationUuid(executionId))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  const owner=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE b.id=${buildProjectId} AND c."ownerId"=${ownerId} AND c."archivedAt" IS NULL AND b.status<>'archived'
      AND c."currentVersion"=${baseVersion} FOR UPDATE OF b,c`;
  if(owner.length!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  const rows=await tx.$queryRaw<Array<{errorCode:string|null}>>`SELECT r."errorCode" FROM "BuildRun" r
    WHERE r.id=${executionId} AND r."buildProjectId"=${buildProjectId} AND r.operation='ai_edit' AND r.status='running'
      AND r.meta->>'kind'=${KIND} AND r.meta->>'userId'=${ownerId} AND r.meta->>'operationId'=${operationId}
      AND r.meta->>'sourceVersion'=${String(baseVersion)}
      AND (${fileRoot??null}::text IS NULL OR (r.meta->>'recoveryRoot'=${fileRoot??null} AND r.meta->>'continuationRequested'='true'
        AND r.meta ? 'continuationGrant' AND NOT r.meta ? 'connectorHandoff' AND COALESCE(r.meta->>'progressStage','') NOT IN ('saving','recovering-verification')
        AND NOT EXISTS(SELECT 1 FROM "ZoeBuildAgentCheckpoint" d WHERE d."buildProjectId"=r."buildProjectId" AND d."userId"=${ownerId} AND d."operationId"=${operationId})))
      FOR UPDATE OF r`;
  if(rows.length!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  if(rows[0]!.errorCode===STOP)throw new ZoeAgentExecutionError("AGENT_EXECUTION_STOPPED");
  if(rows[0]!.errorCode!==null)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
}
/** Final transition shares the source, checkpoint and chat transaction. A late
 * Stop sees succeeded only AFTER commit; any failed source write rolls back
 * this transition. Do not call the separate request finish() to authorize it. */
export async function completeZoeAgentCommitExecution(tx:Prisma.TransactionClient,scope:ZoeAgentCommitExecutionScope,sourceVersion:number) {
  const {baseVersion,executionId}=scope;
  if(!isZoeOperationUuid(executionId)||sourceVersion!==baseVersion+1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  return finishLockedExecution(tx,scope,sourceVersion);
}
async function finishLockedExecution(tx:Prisma.TransactionClient,scope:ZoeAgentCommitExecutionScope,sourceVersion:number){
  const {ownerId,buildProjectId,operationId,baseVersion,executionId}=scope;
  const changed=await tx.$executeRaw`UPDATE "BuildRun" r SET status='succeeded'::"BuildRunStatus", meta=r.meta-'continuationGrant'-'recoveryNextAt'-'recoveryProbes', "completedAt"=clock_timestamp() AT TIME ZONE 'UTC',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
    WHERE r.id=${executionId} AND r."buildProjectId"=${buildProjectId} AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL
      AND r.meta->>'kind'=${KIND} AND r.meta->>'userId'=${ownerId} AND r.meta->>'operationId'=${operationId}
      AND r.meta->>'sourceVersion'=${String(baseVersion)}
      AND EXISTS (SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
        WHERE b.id=${buildProjectId} AND b.status<>'archived' AND c."ownerId"=${ownerId} AND c."archivedAt" IS NULL AND c."currentVersion"=${sourceVersion})`;
  if(changed!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
}

/** Stop is owner-authorized independently of paid entitlement. An exact UUID
 * tombstone handles Stop arriving before admission. It cannot stop a later run. */
export async function stopZoeAgentExecution(scope:Scope):Promise<"stopping"|"stopped"|"finished"> {
  const {client,userId,buildProjectId,executionId}=scope;
  if(!isZoeOperationUuid(executionId))throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  return client.$transaction(async tx=>{
    const owner=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${buildProjectId} AND c."ownerId"=${userId} FOR UPDATE OF b FOR SHARE OF c`;
    if(owner.length!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    const row=await tx.buildRun.findUnique({where:{id:executionId},select:{buildProjectId:true,status:true,meta:true}});
    if(!row){
      // A queued homepage launch is observed using its stable operation UUID.
      // Revoke that queue's grant before inserting the pre-admission Stop tombstone.
      await tx.$executeRaw`UPDATE "BuildRun" SET meta=meta-'continuationGrant'-'recoveryNextAt'-'recoveryProbes',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
        WHERE "buildProjectId"=${buildProjectId} AND operation='generate' AND provider='zoebuild-initial-generation-v1' AND status='queued' AND meta->>'userId'=${userId} AND COALESCE(meta->>'queueExecutionId',meta->>'operationId')=${executionId} AND meta ? 'continuationGrant'`;
      const submittedOperationId=requireZoeAiBillingOperationId({supplied:executionId,purpose:"edit",projectId:buildProjectId});
      await tx.$executeRaw`UPDATE "BuildRun" SET status='canceled',"errorCode"=${STOP},"completedAt"=clock_timestamp() AT TIME ZONE 'UTC',meta=meta-'continuationGrant'-'recoveryNextAt'-'recoveryProbes',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE "buildProjectId"=${buildProjectId} AND operation='generate' AND provider=${GENERATION_SUBMISSION_KIND} AND status='queued' AND meta->>'userId'=${userId} AND meta->>'operationId'=${submittedOperationId}`;
      await tx.buildRun.create({data:{id:executionId,buildProjectId,operation:"ai_edit",status:"canceled",errorCode:STOP,completedAt:new Date(),createdAt:new Date(),meta:{kind:KIND,userId}}});
      return "stopped";
    }
    if(row.buildProjectId!==buildProjectId || !row.meta || typeof row.meta!=="object" || Array.isArray(row.meta) || row.meta.kind!==KIND || row.meta.userId!==userId)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
    if(row.status!=="running"){
      // Only automatic reconstructed epochs inherit this chain; explicit
      // later owner resumes start a new chain and cannot be stopped by an old tab.
      if(row.status==="failed"&&isZoeOperationUuid(row.meta.recoveryRoot)&&typeof row.meta.operationId==="string"){
        const chain=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "BuildRun" WHERE id=${executionId} AND "errorCode"='AGENT_EXECUTION_RECONSTRUCTED'`;
        if(chain.length===1){
          const changed=await tx.$executeRaw`UPDATE "BuildRun" SET "errorCode"=${STOP},"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
            WHERE "buildProjectId"=${buildProjectId} AND operation='ai_edit' AND status='running' AND "errorCode" IS NULL AND meta->>'kind'=${KIND} AND meta->>'userId'=${userId} AND meta->>'operationId'=${row.meta.operationId} AND meta->>'recoveryRoot'=${row.meta.recoveryRoot}`;
          if(changed===1)return "stopping";
        }
      }
      return row.status==="canceled"?"stopped":"finished";
    }
    // Before the first durable checkpoint, an explicit Stop can terminally fence
    // an abandoned initial execution. The project lock serializes checkpoint
    // insertion and retry admission. Old intent receipts/holds remain untouched.
    const meta=row.meta;
    if(meta.sourceVersion===0&&meta.initialCheckpointFence===1&&
      (meta.initialFunding==="paid"||meta.initialFunding==="free_generation")&&
      (meta.initialHandoffStarted===true||meta.initialHandoffStarted===false)){
      const {initialWorkspaceWhere,initialOperationAuthorized}=await import("./initialWorkspaceAuthority");
      const initial=await tx.codeProject.findFirst({where:initialWorkspaceWhere({ownerId:userId,buildProjectId}),select:{creationRequestKey:true}});
      if(typeof meta.operationId==="string"&&await initialOperationAuthorized(tx,{ownerId:userId,buildProjectId,operationId:meta.operationId},initial?.creationRequestKey)){
        const checkpoint=await tx.zoeBuildAgentCheckpoint.findFirst({where:{buildProjectId,userId,operationId:meta.operationId},select:{operationId:true}});
        if(!checkpoint){
          const changed=await tx.buildRun.updateMany({where:{id:executionId,buildProjectId,operation:"ai_edit",status:"running"},data:{status:"canceled",errorCode:STOP,completedAt:new Date(),meta:Object.fromEntries(Object.entries(meta).filter(([k])=>!["continuationGrant","recoveryNextAt","recoveryProbes"].includes(k))) as Prisma.InputJsonValue}});
          if(changed.count!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
          return "stopped";
        }
      }
    }
    const changed=await tx.buildRun.updateMany({where:{id:executionId,status:"running"},data:{errorCode:STOP}});
    return changed.count===1?"stopping":"finished";
  },{isolationLevel:"ReadCommitted"});
}

/** The owner can stop this exact execution from a newly opened editor. */
export async function readZoeAgentExecution(input:Omit<Scope,"executionId">) {
  const rows=await input.client.$queryRaw<Array<{id:string;errorCode:string|null;status:string;updatedAt:Date;continuationRequested:boolean;autoApplyRequested:boolean;progressRevision:string;progressStage:string|null;working:{cursor:number;sequence:number;latest:number;paths:string[];baseVersion:number}|null;queueOperationId:string|null}>>`
    SELECT r.id,r."errorCode",r.status::text AS status,r."updatedAt",COALESCE(r.meta->>'progressRevision','0') AS "progressRevision",r.meta->>'progressStage' AS "progressStage",COALESCE(r.meta->>'continuationRequested'='true',false) AS "continuationRequested",COALESCE(r.meta->>'autoApplyRequested'='true',false) AS "autoApplyRequested",NULL::text AS "queueOperationId",
      CASE WHEN r.status='running' AND r."errorCode" IS NULL AND r.meta->>'sourceVersion'=c."currentVersion"::text AND r.meta ? 'workingTarget'
        THEN jsonb_build_object('cursor',r.meta->'workingTarget'->'cursor','sequence',r.meta->'workingTarget'->'sequence',
          'paths',r.meta->'workingTarget'->'paths','baseVersion',c."currentVersion",
          'latest',(SELECT d."nextStep" FROM "ZoeBuildAgentCheckpoint" d WHERE d."buildProjectId"=b.id AND d."userId"=c."ownerId"
            AND d."operationId"=r.meta->>'operationId' AND d."sourceVersion"=c."currentVersion" AND d."commitOutcome" IS NULL)) END AS working
    FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE b.id=${input.buildProjectId} AND c."ownerId"=${input.userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND r.operation='ai_edit' AND r.meta->>'kind'=${KIND} AND r.meta->>'userId'=${input.userId}
    AND (r.status='running' OR r.id=(SELECT recent.id FROM "BuildRun" recent WHERE recent."buildProjectId"=b.id AND recent.operation='ai_edit' AND recent.meta->>'kind'=${KIND} AND recent.meta->>'userId'=${input.userId} ORDER BY recent."createdAt" DESC,recent.id DESC LIMIT 1))
    UNION ALL
    SELECT r.id,r."errorCode",r.status::text,r."updatedAt",'0','queued',true,
      CASE WHEN r.provider='zoebuild-initial-generation-v1' THEN true ELSE COALESCE(r.meta->>'autoApplyRequested'='true',false) END,
      CASE WHEN r.provider='zoebuild-initial-generation-v1' THEN COALESCE(r.meta->>'queueExecutionId',r.meta->>'operationId') ELSE substring(r.meta->>'operationId' from char_length('zb:edit:'||b.id||':')+1) END,NULL::jsonb
    FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE b.id=${input.buildProjectId} AND c."ownerId"=${input.userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND r.operation='generate' AND r.status='queued' AND r."errorCode" IS NULL AND r.meta->>'userId'=${input.userId} AND r.meta ? 'continuationGrant'
      AND ((r.provider='zoebuild-initial-generation-v1' AND c."currentVersion"=0 AND b.status='draft') OR (r.provider=${GENERATION_SUBMISSION_KIND} AND r.meta->>'kind'=${GENERATION_SUBMISSION_KIND} AND c."currentVersion">0 AND r.meta->>'sourceVersion'=c."currentVersion"::text AND starts_with(r.meta->>'operationId','zb:edit:'||b.id||':')))
    ORDER BY "updatedAt" DESC,id DESC`;
  const active=rows.filter(row=>row.status==="running");
  const queued=rows.filter(row=>row.status==="queued");
  if(queued.length>1||(queued.length&&active.length))throw Error("AGENT_EXECUTION_OBSERVATION_CONFLICT");
  const state=active.length ? active.some(row=>row.errorCode===STOP)?"stopping":"running" : "idle";
  if(queued.length===1){
    const row=queued[0]!;
    if(!isZoeOperationUuid(row.queueOperationId))throw Error("AGENT_EXECUTION_OBSERVATION_INVALID");
    return {state:"running",executionId:row.queueOperationId,continuationRequested:true,autoApplyRequested:row.autoApplyRequested,stage:"queued",revision:`${row.id}:queued:${row.updatedAt.toISOString()}`} as const;
  }
  const current=active.length===1&&isZoeOperationUuid(active[0]?.id)?active[0]:undefined;
  const latest=current??rows.find(row=>row.status!=="running")??rows[0];
  return {state,...(current?.working?{working:current.working}:{}),executionId:current?.id??null,continuationRequested:current?.continuationRequested??false,autoApplyRequested:current?.autoApplyRequested??false,
    stage:current?.progressStage==="saving"?"saving":current?.progressStage==="recovering-verification"?"recovering-verification":current?.progressStage==="waiting-authorization"?"waiting-authorization":null,
    revision:latest?`${latest.id}:${latest.status}:${latest.errorCode??""}:${latest.progressRevision}:${latest.progressStage??""}:${latest.updatedAt.toISOString()}`:null} as const;
}
export async function readZoeAgentExecutionState(input:Omit<Scope,"executionId">) {
  return (await readZoeAgentExecution(input)).state;
}
