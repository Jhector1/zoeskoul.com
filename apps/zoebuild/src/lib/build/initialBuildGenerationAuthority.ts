import "server-only";
import {createHash} from "node:crypto";
import type {Prisma} from "@zoeskoul/db";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
import {parseInitialBuildGeneration,type InitialBuildGeneration} from "./initialBuildGenerationContract";

export const INITIAL_GENERATION_KIND="zoebuild-initial-generation-v1";
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const runId=(ownerId:string,operationId:string)=>`zb-initial:${digest(JSON.stringify([ownerId,operationId]))}`;
export function initialGenerationIdentity(ownerId:string,request:InitialBuildGeneration){
  return {creationKey:`zb:initial:v1:${request.operationId}`,runId:runId(ownerId,request.operationId),
    meta:{kind:INITIAL_GENERATION_KIND,userId:ownerId,operationId:request.operationId,sourceVersion:0,promptSha256:digest(request.prompt)}};
}
type Reader=Pick<Prisma.TransactionClient,"buildRun"|"zoeBuildChatMessage">;
/** The queue's immutable identity is separate from its private scheduler grant. */
export function matchesInitialGenerationMeta(meta:unknown,expected:ReturnType<typeof initialGenerationIdentity>["meta"]):boolean{
  if(!meta||typeof meta!=="object"||Array.isArray(meta))return false;
  const v=meta as Record<string,unknown>;
  return Object.keys(v).every(k=>Object.prototype.hasOwnProperty.call(expected,k)||["continuationGrant","recoveryNextAt","recoveryProbes","queueExecutionId"].includes(k))&&Object.entries(expected).every(([k,x])=>v[k]===x)&&(v.queueExecutionId===undefined||(isZoeOperationUuid(v.queueExecutionId)&&v.queueExecutionId===v.queueExecutionId.toLowerCase()));
}
type Scope=Readonly<{ownerId:string;buildProjectId:string;operationId:string}>;
/** Read-only owner/revision-bound launch. A receipt alone never authorizes AI. */
export async function readQueuedInitialBuildGeneration(client:Reader,scope:Scope):Promise<InitialBuildGeneration|null>{
 return (await readInitialGenerationRequest(client,scope,"queued"))?.request??null;
}
export async function readInitialGenerationRequest(client:Reader,scope:Scope,status:"queued"|"succeeded"):Promise<{request:InitialBuildGeneration;meta:Prisma.InputJsonValue}|null>{
  const {ownerId,buildProjectId,operationId}=scope;
  if(!ownerId||!buildProjectId||!isZoeOperationUuid(operationId)||operationId!==operationId.toLowerCase())return null;
  const run=await client.buildRun.findFirst({where:{id:runId(ownerId,operationId),buildProjectId,
    provider:INITIAL_GENERATION_KIND,operation:"generate",status,errorCode:null,
    buildProject:{is:{status:"draft",stackId:"tanstack-start-v1",codeProject:{is:{ownerId,archivedAt:null,currentVersion:0,visibility:"private",shareToken:null,scopeKind:"personal",revisions:{none:{}},creationRequestKey:`zb:initial:v1:${operationId}`}}}}},select:{meta:true}});
  if(!run)return null;
  const message=await client.zoeBuildChatMessage.findUnique({where:{buildProjectId_clientTurnId:{buildProjectId,clientTurnId:operationId}},select:{role:true,text:true,savedVersion:true}});
  if(message?.role!=="user"||message.savedVersion!==0)return null;
  const request=parseInitialBuildGeneration({operationId,prompt:message.text});
  if(!request||request.prompt!==message.text)return null;
  const expected=initialGenerationIdentity(ownerId,request).meta;
  const meta=run.meta;
  if(!matchesInitialGenerationMeta(meta,expected))return null;
  return {request,meta:meta as Prisma.InputJsonValue};
}
/** Called ONLY inside the existing owner/project-locked execution admission transaction.
 * Completing this queue row records consumption, not successful AI generation.
 * The existing ai_edit execution row owns generation outcome and recovery. */
export async function consumeQueuedInitialBuildGeneration(tx:Reader,scope:Scope & {prompt:string;executionId?:string}):Promise<boolean>{
  const retained=await readInitialGenerationRequest(tx,scope,"queued");
  if(!retained||retained.request.prompt!==scope.prompt)return false;
  const meta=retained.meta as Record<string,unknown>;
  if(meta.queueExecutionId!==undefined&&meta.queueExecutionId!==scope.executionId)return false;
  const identity=initialGenerationIdentity(scope.ownerId,retained.request);
  const changed=await tx.buildRun.updateMany({where:{id:identity.runId,buildProjectId:scope.buildProjectId,
    provider:INITIAL_GENERATION_KIND,operation:"generate",status:"queued",errorCode:null,meta:{equals:retained.meta}},
    data:{status:"succeeded",completedAt:new Date(),meta:identity.meta,summary:"Initial request admitted to the metered execution journal"}});
  return changed.count===1;
}

/** An explicit retry of the exact original request is safe before the first
 * durable edit checkpoint, including after intent handoff, ONLY for executions
 * admitted with the checkpoint-before-edit fence. The intent metering journal
 * still owns uncertain provider outcomes; this does not release a reservation. */
export async function readRecoverableInitialBuildGeneration(client:Reader & Pick<Prisma.TransactionClient,"zoeBuildAgentCheckpoint">,scope:Scope & {funding?:"paid"|"free_generation"}):Promise<InitialBuildGeneration|null>{
 const retained=await readInitialGenerationRequest(client,scope,"succeeded");if(!retained)return null;
 const request=retained.request;
 const operationId=`zb:edit:${scope.buildProjectId}:${scope.operationId}`;
 const checkpoint=await client.zoeBuildAgentCheckpoint.findFirst({where:{buildProjectId:scope.buildProjectId,userId:scope.ownerId,operationId},select:{operationId:true}});
 if(checkpoint)return null;
 const runs=await client.buildRun.findMany({where:{buildProjectId:scope.buildProjectId,operation:"ai_edit",AND:[{meta:{path:["kind"],equals:"zoe-agent-execution-v1"}},{meta:{path:["userId"],equals:scope.ownerId}},{meta:{path:["operationId"],equals:operationId}},{meta:{path:["sourceVersion"],equals:0}}]},select:{status:true,completedAt:true,meta:true},take:101});
 if(!runs.length||runs.length>100)return null;
 let funding:unknown=scope.funding;
 for(const run of runs){
  const meta=run.meta as Record<string,unknown>|null;
  if(!meta||(run.status!=="failed"&&run.status!=="canceled")||!run.completedAt||(meta.initialHandoffStarted!==false&&!(meta.initialHandoffStarted===true&&meta.initialCheckpointFence===1))||(meta.initialFunding!=="paid"&&meta.initialFunding!=="free_generation"))return null;
  if(funding===undefined)funding=meta.initialFunding;
  if(meta.initialFunding!==funding)return null;
 }
 return request;
}

/** Owner-separated namespace for the existing tab-local attempt journal. */
export function initialHomepageAttemptScope(ownerId:string):string {
  return `home-${digest(ownerId).slice(0,32)}`;
}
/** Find the owner-verified initial receipt and, separately, its still-queued request. */
export async function readOwnedInitialBuildGeneration(client:Reader & Pick<Prisma.TransactionClient,"codeProject">,scope:{ownerId:string;buildProjectId:string;codeProjectId:string},recoveryClient?:Reader & Pick<Prisma.TransactionClient,"zoeBuildAgentCheckpoint">):Promise<{operationId:string;queued:InitialBuildGeneration|null;retry?:InitialBuildGeneration}|null>{
  const row=await client.codeProject.findFirst({where:{id:scope.codeProjectId,ownerId:scope.ownerId,archivedAt:null,
    buildProject:{is:{id:scope.buildProjectId,status:{not:"archived"},stackId:"tanstack-start-v1"}}},select:{creationRequestKey:true,currentVersion:true}});
  const key=row?.creationRequestKey;
  if(typeof key!=="string"||!key.startsWith("zb:initial:v1:"))return null;
  const operationId=key.slice("zb:initial:v1:".length);
  if(!isZoeOperationUuid(operationId)||operationId!==operationId.toLowerCase())return null;
  const queued=row?.currentVersion===0?await readQueuedInitialBuildGeneration(client,{ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,operationId}):null;
  const retry=!queued&&row?.currentVersion===0&&recoveryClient?await readRecoverableInitialBuildGeneration(recoveryClient,{ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,operationId}):null;
  return {operationId,queued,...(retry?{retry}:{})};
}

/** Private read-only fence for independent saved-source dependency bootstrap.
 * The canonical agent candidate preparation does not use that HTTP route. */
export async function hasRetainedInitialStarter(client:Pick<Prisma.TransactionClient,"codeProject">,scope:{ownerId:string;buildProjectId:string}):Promise<boolean>{
  const row=await client.codeProject.findFirst({where:{ownerId:scope.ownerId,archivedAt:null,currentVersion:0,
    creationRequestKey:{startsWith:"zb:initial:v1:"},buildProject:{is:{id:scope.buildProjectId,status:"draft",stackId:"tanstack-start-v1"}}},select:{id:true}});
  return row!==null;
}
