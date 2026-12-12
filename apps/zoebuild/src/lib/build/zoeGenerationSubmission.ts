import "server-only";
import {readZoeSavedRepairScope,matchesSavedRepairProvenance} from "./zoeSavedRepairScope";
import {readOwnedCurrentAgentAppliedRevision} from "./zoeSavedRepairProvenance";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {isZoeOperationUuid,requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import {GENERATION_GRANT_TTL,sealGenerationGrant,validGenerationGrant,type GenerationGrant,type GenerationScope} from "./zoeDurableGenerationGrant";

import {GENERATION_SUBMISSION_KIND,generationSubmissionRowId} from "./zoeGenerationSubmissionJournal";
import {scopeForCodeProject} from "./zoeVersionChatScope";
export class ZoeGenerationSubmissionError extends Error {
  constructor(readonly code:"GENERATION_SUBMISSION_INVALID"|"GENERATION_SUBMISSION_CONFLICT"|"GENERATION_SUBMISSION_STALE"|"GENERATION_SUBMISSION_ACTIVE"|"GENERATION_SUBMISSION_STOPPED") {super(code);this.name="ZoeGenerationSubmissionError";}
}
type Input=Readonly<{userId:string;projectId:string;operationUuid:string;clientTurnId:string;sourceVersion:number;sessionHash:string;funding:GenerationGrant["funding"];body:unknown}>;
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
function record(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==="object"&&!Array.isArray(v);}
function textList(v:unknown):v is string[]{return Array.isArray(v)&&v.length<=6&&v.every(x=>typeof x==="string"&&x.length<=1000);}
/** Saved-source intent and explicitly bounded saved-revision repair.
 * Zero-head creation retains its existing atomic homepage admission. */
export function prepareGenerationSubmission(input:Input,now=Date.now()){
  const {userId,projectId,operationUuid,clientTurnId,sourceVersion,funding,sessionHash}=input;
  const b=input.body;
  if(!isZoeOperationUuid(operationUuid)||operationUuid!==operationUuid.toLowerCase()||!isZoeOperationUuid(clientTurnId)||!Number.isSafeInteger(sourceVersion)||sourceVersion<1||sourceVersion>=1_000_000_000||!record(b)||Object.keys(b).some(k=>!["prompt","baseVersion","previousInstructions","conversation","autoContinue","autoApplyVerified","savedRepair"].includes(k))||b.baseVersion!==sourceVersion||typeof b.prompt!=="string"||!b.prompt.trim()||b.prompt.trim().length>8000||!textList(b.previousInstructions??[])||!textList(b.conversation)||(b.autoContinue!==undefined&&typeof b.autoContinue!=="boolean")||(b.autoApplyVerified!==undefined&&typeof b.autoApplyVerified!=="boolean"))throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_INVALID");
  const operationId=requireZoeAiBillingOperationId({supplied:operationUuid,purpose:"edit",projectId});
  const scope:GenerationScope={rowId:generationSubmissionRowId(userId,projectId,operationId),userId,projectId,operationId,sourceVersion};
  const savedRepair=b.savedRepair===undefined?null:readZoeSavedRepairScope(b.savedRepair,sourceVersion);
  if(b.savedRepair!==undefined&&!savedRepair)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_INVALID");
  const body={prompt:b.prompt.trim(),baseVersion:sourceVersion,...(savedRepair?{}:{previousInstructions:b.previousInstructions??[]}),conversation:b.conversation,autoContinue:true,autoApplyVerified:b.autoApplyVerified===true,...(savedRepair?{savedRepair}:{})};
  const grant:GenerationGrant={sessionHash,funding,expiresAt:now+GENERATION_GRANT_TTL,recoveries:0,route:savedRepair?"edit":"intent",body};
  if(!validGenerationGrant(grant,scope)||Buffer.byteLength(JSON.stringify(body),"utf8")>24*1024)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_INVALID");
  const meta={kind:GENERATION_SUBMISSION_KIND,userId,operationId,sourceVersion,clientTurnId,autoApplyRequested:body.autoApplyVerified,submissionHash:digest([body,clientTurnId,funding])};
  return {scope,grant,meta,prompt:body.prompt,executionId:operationUuid};
}
/** Internal API boundary. Caller MUST derive userId/sessionHash/funding from
 * fresh authenticated authority, not user JSON. No model/Runner calls here.
 * Receipt means committed submission, never funded or completed generation. */
export async function enqueueZoeGenerationSubmission(client:PrismaClient,input:Input){
  const p=prepareGenerationSubmission(input);
  const {scope,meta,executionId}=p;
  return client.$transaction(async tx=>{
    const owner=await tx.$queryRaw<Array<{currentVersion:number;meta:unknown}>>`SELECT c."currentVersion",c.meta FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${scope.projectId} AND c."ownerId"=${scope.userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' FOR UPDATE OF b FOR SHARE OF c`;
    if(owner.length!==1)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_STALE");
    const existing=await tx.buildRun.findUnique({where:{id:scope.rowId},select:{buildProjectId:true,operation:true,provider:true,status:true,meta:true}});
    if(existing){
      const priorMeta=existing.meta;
      if(existing.buildProjectId!==scope.projectId||existing.operation!=="generate"||existing.provider!==GENERATION_SUBMISSION_KIND||!record(priorMeta)||!Object.entries(meta).every(([k,v])=>priorMeta[k]===v))throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_CONFLICT");
      return {executionId,submissionStatus:existing.status};
    }
    if(owner[0]!.currentVersion!==scope.sourceVersion)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_STALE");
    const epoch=await tx.buildRun.findUnique({where:{id:executionId},select:{status:true}});
    if(epoch)throw new ZoeGenerationSubmissionError(epoch.status==="canceled"?"GENERATION_SUBMISSION_STOPPED":"GENERATION_SUBMISSION_CONFLICT");
    const active=await tx.buildRun.findFirst({where:{buildProjectId:scope.projectId,OR:[{operation:"ai_edit",status:"running",meta:{path:["kind"],equals:"zoe-agent-execution-v1"}},{operation:"generate",provider:GENERATION_SUBMISSION_KIND,status:"queued"}]},select:{id:true}});
    if(active)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_ACTIVE");
    const sealed=sealGenerationGrant(scope,p.grant);
    const chatScope=scopeForCodeProject(owner[0]!.currentVersion,owner[0]!.meta);
    const savedRepair=readZoeSavedRepairScope(p.grant.body.savedRepair,scope.sourceVersion);
    if(savedRepair&&(savedRepair.savedVersion!==chatScope.savedVersion||!matchesSavedRepairProvenance(savedRepair,await readOwnedCurrentAgentAppliedRevision(tx,{userId:scope.userId,projectId:scope.projectId,sourceVersion:scope.sourceVersion}))))throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_STALE");
    const turn={buildProjectId:scope.projectId,savedVersion:chatScope.savedVersion,clientTurnId:input.clientTurnId,role:"user" as const,text:p.prompt};
    const inserted=await tx.zoeBuildChatMessage.createMany({data:[turn],skipDuplicates:true});
    if(inserted.count!==1){
      const prior=await tx.zoeBuildChatMessage.findUnique({where:{buildProjectId_clientTurnId:{buildProjectId:scope.projectId,clientTurnId:input.clientTurnId}},select:{role:true,text:true,savedVersion:true}});
      if(prior?.role!=="user"||prior.text!==p.prompt||prior.savedVersion!==chatScope.savedVersion)throw new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_CONFLICT");
    }
    await tx.buildRun.create({data:{id:scope.rowId,buildProjectId:scope.projectId,operation:"generate",status:"queued",provider:GENERATION_SUBMISSION_KIND,meta:{...meta,continuationGrant:sealed}}});
    return {executionId,submissionStatus:"queued" as const};
  },{isolationLevel:"ReadCommitted"});
}
