import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {isZoeOperationUuid,requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import {INITIAL_GENERATION_KIND,initialGenerationIdentity,initialRetryBody,readInitialGenerationRequest,readRecoverableInitialBuildGeneration} from "./initialBuildGenerationAuthority";
import {GENERATION_GRANT_TTL,sealGenerationGrant,type GenerationGrant} from "./zoeDurableGenerationGrant";
import {ZoeGenerationSubmissionError} from "./zoeGenerationSubmission";

type Input=Readonly<{userId:string;projectId:string;sourceVersion:number;operationUuid:string;executionId:string;sessionHash:string;funding:GenerationGrant["funding"]}>;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const conflict=()=>new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_CONFLICT");
/** Explicit retry of the exact retained initial instruction, not a new prompt.
 * A new execution epoch permits Stop to address this retry without changing
 * the original logical operation, metered step identities or user chat row. */
export async function retryInitialGeneration(client:PrismaClient,input:Input){
  if(input.sourceVersion!==0||!isZoeOperationUuid(input.executionId)||input.executionId!==input.executionId.toLowerCase()||!isZoeOperationUuid(input.operationUuid)||input.operationUuid!==input.operationUuid.toLowerCase()||input.executionId===input.operationUuid||!/^[a-f0-9]{64}$/.test(input.sessionHash))throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_INVALID");
  const operationId=requireZoeAiBillingOperationId({supplied:input.operationUuid,purpose:"edit",projectId:input.projectId});
  const scope={ownerId:input.userId,buildProjectId:input.projectId,operationId:input.operationUuid};
  if(await readGenerationAuthority(client,{userId:input.userId,sessionHash:input.sessionHash})!=="active")throw conflict();
  const ownership=await acquireZoeGenerationOwnership(input.projectId);
  if(!ownership)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_ACTIVE");
  try{
    await ownership.check();
    return await client.$transaction(async tx=>{
      const owner=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${input.projectId} AND c."ownerId"=${input.userId} AND c."archivedAt" IS NULL AND b.status='draft' AND b."stackId"='tanstack-start-v1' AND c."currentVersion"=0 AND starts_with(c."creationRequestKey",'zb:initial:v1:') FOR UPDATE OF b FOR SHARE OF c`;
      if(owner.length!==1)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_STALE");
      if(await readGenerationAuthority(tx,{userId:input.userId,sessionHash:input.sessionHash})!=="active")throw conflict();
      // A retransmission of the same command cannot enqueue a second attempt
      // after its original epoch has already been consumed or settled.
      const prior=await tx.buildRun.findUnique({where:{id:input.executionId},select:{buildProjectId:true,operation:true,status:true,meta:true}});
      if(prior){
        if(prior.buildProjectId!==input.projectId||prior.operation!=="ai_edit"||!record(prior.meta)||prior.meta.kind!=="zoe-agent-execution-v1"||prior.meta.userId!==input.userId||prior.meta.operationId!==operationId||prior.meta.sourceVersion!==0||prior.meta.initialFunding!==input.funding)throw conflict();
        return {executionId:input.executionId,submissionStatus:prior.status};
      }
      const active=await tx.buildRun.findFirst({where:{buildProjectId:input.projectId,operation:"ai_edit",status:"running"},select:{id:true}});
      if(active)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_ACTIVE");
      const checkpoint=await tx.zoeBuildAgentCheckpoint.findFirst({where:{buildProjectId:input.projectId,userId:input.userId,operationId},select:{operationId:true}});
      if(checkpoint)throw conflict();
      const otherQueue=await tx.buildRun.findFirst({where:{buildProjectId:input.projectId,operation:"generate",status:"queued",provider:INITIAL_GENERATION_KIND,id:{not:initialGenerationIdentity(input.userId,{operationId:input.operationUuid,prompt:""}).runId}},select:{id:true}});
      if(otherQueue)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_ACTIVE");
      const queued=await readInitialGenerationRequest(tx,scope,"queued");
      const consumed=queued?null:await readInitialGenerationRequest(tx,scope,"succeeded");
      const retained=queued??consumed;
      const retainedMeta:unknown=retained?.meta;
      if(!retained||!record(retainedMeta))throw conflict();
      if(queued&&retainedMeta.continuationGrant){
        // Do not overwrite an extant grant, including revoked or unavailable
        // authority. Its separate recovery policy still owns that decision.
        if(retainedMeta.queueExecutionId!==input.executionId)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_ACTIVE");
        return {executionId:input.executionId,submissionStatus:"queued" as const};
      }
      // A consumed request must pass the exact historical funding/checkpoint
      // fence. A queued request without a grant has not been admitted; only a
      // fresh explicit command may queue a new execution epoch for it.
      if(consumed&&!(await readRecoverableInitialBuildGeneration(tx,{...scope,funding:input.funding})))throw conflict();
      const identity=initialGenerationIdentity(input.userId,retained.request);
      const grant=sealGenerationGrant({rowId:identity.runId,userId:input.userId,projectId:input.projectId,operationId,sourceVersion:0},{sessionHash:input.sessionHash,funding:input.funding,expiresAt:Date.now()+GENERATION_GRANT_TTL,recoveries:0,route:"intent",body:initialRetryBody(scope,retained.request,retained.meta,input.funding)});
      await ownership.check();
      const changed=await tx.buildRun.updateMany({where:{id:identity.runId,buildProjectId:input.projectId,provider:INITIAL_GENERATION_KIND,operation:"generate",status:queued?"queued":"succeeded",errorCode:null,meta:{equals:retained.meta}},data:{status:"queued",completedAt:null,summary:null,meta:{...identity.meta,...(typeof retainedMeta.submissionSha256==="string"?{submissionSha256:retainedMeta.submissionSha256,retryContextGrant:retainedMeta.retryContextGrant}:{}),queueExecutionId:input.executionId,continuationGrant:grant} as Prisma.InputJsonValue}});
      if(changed.count!==1)throw conflict();
      await ownership.check();
      return {executionId:input.executionId,submissionStatus:"queued" as const};
    },{isolationLevel:"ReadCommitted"});
  }finally{await ownership.close();}
}
