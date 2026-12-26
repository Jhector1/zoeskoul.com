import "server-only";
import {GENERATION_SUBMISSION_KIND,appendGenerationSubmissionTerminalReply} from "./zoeGenerationSubmissionJournal";
import {startGenerationWorkerLoop,type GenerationWorkerLoop} from "./zoeGenerationWorkerLoop";
import {readConnectorHandoff,type ConnectorHandoff} from "../integrations/connectorAuthorizationContract";
import {randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership,type ZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {resolveZoeBuildOrigins} from "@/lib/appOrigins";
import {loadBuildAccessSnapshot} from "./buildAccessSnapshot";
import {bindDurableGenerationRequest,openGenerationGrant,GENERATION_RECOVERY_LIMIT,type GenerationScope,type GenerationGrant} from "./zoeDurableGenerationGrant";
import {verificationRetryCheckpointCurrent} from "./zoeVerificationRetryPolicy";
import {readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import {isZoeOperationUuid,ZOE_AI_OPERATION_HEADER,ZOE_AGENT_EXECUTION_HEADER} from "./aiBillingOperationIdentity";

export const GENERATION_SCAN_MS=10_000;
const BATCH=24,MAX_CONCURRENT=2,MAX_PROBES=12;
const STOP="AGENT_EXECUTION_STOP_REQUESTED";
type Row=Readonly<{id:string;projectId:string;userId:string;operationId:string;sourceVersion:number;currentVersion:number;archived:boolean;status:"queued"|"running";errorCode:string|null;meta:unknown}>;
type ProbeDisposition="retry"|"pause"|"stop";
type Checkpoint=Awaited<ReturnType<typeof readOwnedZoeAgentCheckpoint>>;
export type GenerationSupervisorPort=Readonly<{
  ownership:(projectId:string)=>Promise<ZoeGenerationOwnership|null>;
  reload:(id:string)=>Promise<Row|null>;
  open:(scope:GenerationScope,meta:unknown)=>GenerationGrant;
  authority:(grant:GenerationGrant,scope:GenerationScope)=>Promise<"ready"|"revoked"|"unavailable"|"reauthorization_required">;
  checkpoint:(scope:GenerationScope)=>Promise<Checkpoint>;
  connectorsReady?:(scope:GenerationScope,handoff:ConnectorHandoff)=>Promise<boolean>;
  dispatch:(input:{scope:GenerationScope;grant:GenerationGrant;ownership:ZoeGenerationOwnership;priorRunning:boolean;route:"intent"|"edit";body:Record<string,unknown>;executionId:string})=>Promise<number>;
  disposition:(row:Row,ownership:ZoeGenerationOwnership,kind:ProbeDisposition)=>Promise<void>;
  now:()=>number;
  uuid:()=>string;
}>;
function meta(value:unknown):Record<string,unknown>|null{return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;}
function same(row:Row,prior:Row){return row.id===prior.id&&row.projectId===prior.projectId&&row.userId===prior.userId&&row.operationId===prior.operationId&&row.sourceVersion===prior.sourceVersion&&row.status===prior.status;}
export function recoveryProbeDelay(probe:number){return Math.min(15*60_000,15_000*2**Math.min(Math.max(probe-1,0),6));}
/** The project session is an exclusion capability, not the task authority.
 * Every reconstructed invocation still traverses the same owner/session,
 * funding, reservation, checkpoint and promotion boundaries as a browser.
 * No old epoch is retired until the successor is admitted in ONE transaction. */
export async function recoverDurableGeneration(row:Row,port:GenerationSupervisorPort):Promise<"busy"|"gone"|"recovered"|"paused"|"deferred">{
  const ownership=await port.ownership(row.projectId);
  if(!ownership)return "busy";
  try{
    await ownership.check();
    const current=await port.reload(row.id);
    if(!current||!same(current,row))return "gone";
    const m=meta(current.meta);
    if(!m?.continuationGrant)return "gone";
    const dispose=async(kind:ProbeDisposition)=>{await ownership.check();await port.disposition(current,ownership,kind);return kind==="retry"?"deferred" as const:"paused" as const;};
    if(current.errorCode===STOP)return dispose("stop");
    if(current.errorCode!==null||current.archived||current.sourceVersion!==current.currentVersion)return dispose("pause");
    if(typeof m.recoveryNextAt==="number"&&m.recoveryNextAt>port.now())return "deferred";
    const scope:GenerationScope={rowId:current.id,userId:current.userId,projectId:current.projectId,operationId:current.operationId,sourceVersion:current.sourceVersion};
    const uuid=scope.operationId.slice(`zb:edit:${scope.projectId}:`.length);
    if(!isZoeOperationUuid(uuid)||scope.operationId!==`zb:edit:${scope.projectId}:${uuid}`)return dispose("pause");
    let grant:GenerationGrant;
    try{grant=port.open(scope,m.continuationGrant);}catch{return dispose("pause");}
    const priorRunning=current.status==="running";
    let authorization:Awaited<ReturnType<GenerationSupervisorPort["authority"]>>;
    try{authorization=await port.authority(grant,scope);}catch{return dispose("retry");}
    // Pre-cutover grants have no persistent revocation provenance. Preserve
    // their exact ciphertext and checkpoint until explicit owner reauthorization.
    if(authorization==="reauthorization_required")return "deferred";
    if(grant.expiresAt<=port.now()||(priorRunning&&grant.recoveries>=GENERATION_RECOVERY_LIMIT))return dispose("pause");
    if(authorization==="revoked")return dispose("pause");
    if(authorization==="unavailable")return dispose("retry");
    // A checkpoint always wins over original intent/transport. It contains
    // the frozen conversation, ordinal, funding, candidate and retry ID.
    let checkpoint:Checkpoint;
    try{checkpoint=await port.checkpoint(scope);}catch{return dispose("retry");}
    if(checkpoint&&(checkpoint.sourceVersion!==scope.sourceVersion||checkpoint.draft.funding!==grant.funding))return dispose("pause");
    if(!checkpoint&&(grant.body.resumeCheckpoint===true||m.progressStage==="saving"))return dispose("pause");
    if(checkpoint&&grant.body.savedRepair!==undefined&&JSON.stringify(checkpoint.draft.savedRepair)!==JSON.stringify(grant.body.savedRepair))return dispose("pause");
    if(grant.body.verificationOnly===true&&(!checkpoint||!verificationRetryCheckpointCurrent(checkpoint.draft.state,grant.body.verificationDraftSha256)))return dispose("pause");
    if(!checkpoint&&Object.prototype.hasOwnProperty.call(m,"connectorHandoff")){
      const handoff=readConnectorHandoff(m);
      if(!handoff||grant.route!=="intent"||!port.connectorsReady)return dispose("pause");
      try{if(!await port.connectorsReady(scope,handoff))return "deferred";}catch{return dispose("retry");}
    }
    const route=checkpoint?"edit":grant.route;
    const body=checkpoint?{resumeCheckpoint:true,baseVersion:scope.sourceVersion,autoContinue:true,
      ...(scope.sourceVersion===0||grant.body.autoApplyVerified===true?{autoApplyVerified:true}:{}),...(grant.body.upgradeExistingMedia===true&&checkpoint.draft.state.mediaOptimization!==true?{upgradeExistingMedia:true}:{}),...(grant.body.verificationOnly===true?{verificationOnly:true,verificationDraftSha256:grant.body.verificationDraftSha256}:{})}:grant.body;
    const queueEpoch=scope.sourceVersion===0?m.queueExecutionId:undefined;
    if(queueEpoch!==undefined&&(!isZoeOperationUuid(queueEpoch)||queueEpoch!==queueEpoch.toLowerCase()))return dispose("pause");
    const executionId=current.status==="queued"?(typeof queueEpoch==="string"?queueEpoch:uuid):port.uuid();
    await ownership.check();
    let status:number;
    try{status=await port.dispatch({scope,grant,ownership,priorRunning,route,body,executionId});}
    catch{
      // The response may have been lost after admission. Never mark the
      // successor failed; it owns a separate exact row and sealed grant.
      if((await port.reload(current.id))?.status!==current.status)return "recovered";
      return dispose("retry");
    }
    // If admission committed, the original queue/epoch is no longer active.
    // The canonical handler has already settled or retained its successor.
    const after=await port.reload(current.id);
    if(!after||!same(after,current)||!meta(after.meta)?.continuationGrant)return "recovered";
    if(status===429||status>=500)return dispose("retry");
    return dispose("pause");
  }finally{await ownership.close();}
}

/** Production adapter. Private grant ciphertext is never returned by any API. */
function queryRows(client:PrismaClient,id:string|null,cursor:string){
  return client.$queryRaw<Row[]>`SELECT r.id,b.id AS "projectId",c."ownerId" AS "userId",
      CASE WHEN r.operation='generate' AND r.provider='zoebuild-initial-generation-v1' THEN 'zb:edit:'||b.id||':'||(r.meta->>'operationId') ELSE r.meta->>'operationId' END AS "operationId",
      CASE WHEN jsonb_typeof(r.meta->'sourceVersion')='number' THEN (r.meta->>'sourceVersion')::integer ELSE -1 END AS "sourceVersion",
      c."currentVersion",(c."archivedAt" IS NOT NULL OR b.status='archived') AS archived,r.status::text AS status,r."errorCode",r.meta
    FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE r.meta ? 'continuationGrant' AND r.meta->>'userId'=c."ownerId" AND
      ((r.operation='ai_edit' AND r.status='running' AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'continuationRequested'='true') OR
       (r.operation='generate' AND r.status='queued' AND r.provider='zoebuild-initial-generation-v1' AND r.meta->>'kind'='zoebuild-initial-generation-v1') OR
       (r.operation='generate' AND r.status='queued' AND r.provider=${GENERATION_SUBMISSION_KIND} AND r.meta->>'kind'=${GENERATION_SUBMISSION_KIND}))
      AND (${id}::text IS NULL OR r.id=${id}) AND (${id}::text IS NOT NULL OR r.id COLLATE "C">${cursor}) ORDER BY r.id COLLATE "C" LIMIT ${BATCH}`;
}
async function recordDisposition(client:PrismaClient,row:Row,ownership:ZoeGenerationOwnership,kind:ProbeDisposition){
  await ownership.check();
  await client.$transaction(async tx=>{
    const project=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${row.projectId} AND c."ownerId"=${row.userId} FOR UPDATE OF b FOR SHARE OF c`;
    if(project.length!==1)return;
    const fresh=await tx.buildRun.findUnique({where:{id:row.id},select:{status:true,errorCode:true,meta:true}});
    const m=meta(fresh?.meta);
    if(!fresh||fresh.status!==row.status||!m?.continuationGrant||JSON.stringify(m.continuationGrant)!==JSON.stringify(meta(row.meta)?.continuationGrant))return;
    const stopped=fresh.errorCode===STOP||kind==="stop";
    const count=typeof m.recoveryProbes==="number"&&Number.isSafeInteger(m.recoveryProbes)&&m.recoveryProbes>=0?m.recoveryProbes+1:1;
    if(kind==="retry"&&!stopped&&fresh.errorCode===null&&count<MAX_PROBES){
      const next=Date.now()+recoveryProbeDelay(count);
      await tx.$executeRaw`UPDATE "BuildRun" SET meta=jsonb_set(jsonb_set(meta,'{recoveryProbes}',to_jsonb(${count}::integer)),'{recoveryNextAt}',to_jsonb(${String(next)}::bigint)),"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${row.id} AND status::text=${row.status}`;
      return;
    }
    if(row.status==="queued"&&m.kind===GENERATION_SUBMISSION_KIND){
      const code=stopped?STOP:"AGENT_RECOVERY_AUTHORIZATION_REQUIRED";
      const changed=await tx.$executeRaw`UPDATE "BuildRun" SET status=CASE WHEN ${stopped} THEN 'canceled'::"BuildRunStatus" ELSE 'failed'::"BuildRunStatus" END,"errorCode"=${code},meta=meta-'continuationGrant'-'recoveryProbes'-'recoveryNextAt',"completedAt"=clock_timestamp() AT TIME ZONE 'UTC',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${row.id} AND status='queued'`;
      if(changed===1)await appendGenerationSubmissionTerminalReply(tx,{rowId:row.id,userId:row.userId,projectId:row.projectId,operationId:row.operationId,sourceVersion:row.sourceVersion},m.clientTurnId,stopped);
    }else if(row.status==="queued"){
      // Keep the original request available for an explicit new authorization.
      // No browser or scheduler can continue using the revoked grant.
      await tx.$executeRaw`UPDATE "BuildRun" SET meta=meta-'continuationGrant'-'recoveryProbes'-'recoveryNextAt',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${row.id} AND status='queued'`;
    }else{
      const code=stopped?STOP:"AGENT_RECOVERY_AUTHORIZATION_REQUIRED";
      await tx.$executeRaw`UPDATE "BuildRun" SET status=CASE WHEN ${stopped} THEN 'canceled'::"BuildRunStatus" ELSE 'failed'::"BuildRunStatus" END,"errorCode"=${code},meta=meta-'continuationGrant'-'recoveryProbes'-'recoveryNextAt',"completedAt"=clock_timestamp() AT TIME ZONE 'UTC',"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${row.id} AND status='running'`;
    }
  },{isolationLevel:"ReadCommitted"});
}
async function dispatch(input:Parameters<GenerationSupervisorPort["dispatch"]>[0]):Promise<number>{
  const origin=new URL(resolveZoeBuildOrigins().zoebuildOrigin).origin;
  const uuid=input.scope.operationId.slice(`zb:edit:${input.scope.projectId}:`.length);
  const request=new Request(new URL(`/api/build/projects/${input.scope.projectId}/assistant/${input.route}`,origin),{method:"POST",headers:{
    "Content-Type":"application/json","Accept":"text/event-stream","Origin":origin,[ZOE_AI_OPERATION_HEADER]:uuid,[ZOE_AGENT_EXECUTION_HEADER]:input.executionId},body:JSON.stringify(input.body)});
  bindDurableGenerationRequest(request,{scope:input.scope,grant:input.grant,ownership:input.ownership,priorRunning:input.priorRunning});
  const ctx={params:Promise.resolve({buildProjectId:input.scope.projectId})};
  const execute=input.route==="intent"?(await import("./zoeAssistantIntentService")).executeZoeIntent:(await import("./zoeAssistantEditService")).executeZoeEdit;
  const retained:Promise<void>[]=[];
  try{
  const response=await execute(request,ctx,work=>{const task=Promise.resolve().then(work);void task.catch(()=>{});retained.push(task);});
  // Drain the existing response rather than depending on any browser or
  // Next request after() context. No private output is logged or buffered.
  const reader=response.body?.getReader();
  if(reader){try{while(!(await reader.read()).done){/* activity is durable */}}finally{reader.releaseLock();}}
  return response.status;
  }finally{await Promise.allSettled(retained);}
}
const productionPort:GenerationSupervisorPort={ownership:acquireZoeGenerationOwnership,
  reload:async id=>(await queryRows(prisma,id,""))[0]??null,open:openGenerationGrant,
  authority:async(grant,scope)=>{
    const authority=await readGenerationAuthority(prisma,{userId:scope.userId,sessionHash:grant.sessionHash});
    if(authority==="missing")return "reauthorization_required";
    if(authority!=="active")return "revoked";
    const access=await loadBuildAccessSnapshot(scope.userId);
    return (access.entitlements.length===0)===(grant.funding==="free_generation")?"ready":"revoked";
  },
  connectorsReady:async (scope,handoff)=>(await import("../integrations/connectorAuthorizationRegistry")).connectorAuthorizationRegistry.ready(prisma,{buildProjectId:scope.projectId,ownerId:scope.userId,executionId:scope.rowId,sourceVersion:scope.sourceVersion},handoff.requirements),
  checkpoint:scope=>readOwnedZoeAgentCheckpoint({client:prisma,userId:scope.userId,buildProjectId:scope.projectId,operationId:scope.operationId}),
  dispatch,disposition:(row,owner,kind)=>recordDisposition(prisma,row,owner,kind),now:Date.now,uuid:randomUUID};

type CopiedRuntimeRow=Readonly<{id:string;projectId:string;meta:null;expiredCopiedRuntime:true}>;
export async function scanSupervisorRows(client:PrismaClient,cursor:string):Promise<readonly (Row|CopiedRuntimeRow)[]> {
 const [generation,runtimes]=await Promise.all([queryRows(client,null,cursor),client.$queryRaw<CopiedRuntimeRow[]>`SELECT r.id,r."buildProjectId" AS "projectId",NULL::jsonb AS meta,true AS "expiredCopiedRuntime"
 FROM "BuildRun" r JOIN "BuildResource" a ON a.id=r.meta->>'resourceId' AND a."buildProjectId"=r."buildProjectId"
 WHERE r.status='running' AND r.operation='test' AND r.provider='zoebuild-verification-runtime-v1' AND r.id COLLATE "C">${cursor}
 AND a.status='ready' AND a.type='database' AND a.provider='zoebuild-independent-postgres-v1' AND a.config->>'environment'='verification' AND a.config ? 'existingDataVerification' AND NOT (a.config ? 'publicationOperationId')
 AND CASE WHEN jsonb_typeof(a.config->'expiresAtMs')='number' THEN (a.config->>'expiresAtMs')::numeric<=extract(epoch from clock_timestamp())*1000 ELSE false END
 AND NOT EXISTS (SELECT 1 FROM "BuildRun" other WHERE other."buildProjectId"=r."buildProjectId" AND other.id<>r.id AND other.status IN ('queued','running'))
 ORDER BY r.id COLLATE "C" LIMIT ${BATCH}`]);
 return [...generation,...runtimes].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0).slice(0,BATCH);
}

const globalSupervisor=globalThis as typeof globalThis&{__zoeDurableGenerationSupervisor?:GenerationWorkerLoop};
/** Canonical worker entrypoint. No web launcher readiness or request lifetime
 * participates in scheduling. Per-job authority, funding, ownership and Runner
 * fences remain in the same engine. Only the standalone worker calls this. */
export function startZoeGenerationSupervisor():GenerationWorkerLoop{
  if(process.env.ZOEBUILD_GENERATION_WORKER_PROCESS!=="1"||!process.argv[1]?.endsWith("/zoebuild-generation-worker.cjs")||process.argv[2]!=="--run"||process.env.NODE_ENV==="test"||process.env.NEXT_RUNTIME||process.env.NEXT_PHASE==="phase-production-build"||process.env.NEXT_PRIVATE_BUILD_WORKER==="1"||process.env.ZOEBUILD_BUILD_CHECK==="1")throw Error("GENERATION_WORKER_RUNTIME_REQUIRED");
  if(globalSupervisor.__zoeDurableGenerationSupervisor)return globalSupervisor.__zoeDurableGenerationSupervisor;
  let storageCursor="",nextStorageScan=0,nextDeepAudit=0,deepAudit=false;
  const worker=startGenerationWorkerLoop({
    advanceStorage:async()=>{
      if(Date.now()<nextStorageScan)return;
      nextStorageScan=Date.now()+10000;
      const {advanceStorageMeasurements}=await import("./managedBinaryResource");
      // Fix the audit mode for a complete cursor traversal. A restart
      // immediately revisits interrupted work through the same durable rows.
      if(!storageCursor)deepAudit=Date.now()>=nextDeepAudit;
      storageCursor=await advanceStorageMeasurements(prisma,storageCursor,{deepAudit});
      if(!storageCursor&&deepAudit)nextDeepAudit=Date.now()+5*60_000;
    },
    scan:cursor=>scanSupervisorRows(prisma,cursor),
    recover:async row=>{if("expiredCopiedRuntime" in row){const {reconcileExpiredCopiedRuntime}=await import("./standaloneSyntheticBrowserDebug");await reconcileExpiredCopiedRuntime(prisma,row.id);}else await recoverDurableGeneration(row,productionPort);},
    advanceVideos:async()=>{const m=await import("./zoeVideoAuthorizedAdvance");await m.advanceDueCreditMeteredZoeVideos();},
    advanceUploads:async()=>{const m=await import("./zoeOriginalMultipartAdvance");await m.advanceDueOriginalMultipart();},
    advanceReplacements:async()=>{const m=await import("./advanceManagedImageReplacement");await m.advanceDueManagedImageReplacements();},
    advanceEmails:async()=>{const m=await import("./zoeGenerationEmailJournal");await m.advanceDueGenerationEmails(prisma);},
    warn:phase=>console.warn("[ZOE-GENERATION-SUPERVISOR] "+phase+" unavailable; durable work retained"),
    now:Date.now,scanMs:GENERATION_SCAN_MS,maxConcurrent:MAX_CONCURRENT,
  });
  globalSupervisor.__zoeDurableGenerationSupervisor=worker;
  console.info("[ZOE-GENERATION-SUPERVISOR] ready",{scanMs:GENERATION_SCAN_MS,maxConcurrent:MAX_CONCURRENT});
  return worker;
}
