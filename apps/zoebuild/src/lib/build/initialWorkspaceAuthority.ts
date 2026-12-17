import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
import {readInitialGenerationRequest} from "./initialBuildGenerationAuthority";

/** Zero is a private initial source identity, never a saved revision. */
export function initialWorkspaceOperationId(key: unknown): string | null {
  if(typeof key!=="string"||!key.startsWith("zb:initial:v1:"))return null;
  const operationId=key.slice("zb:initial:v1:".length);
  return isZoeOperationUuid(operationId)&&operationId===operationId.toLowerCase()?operationId:null;
}
export function initialWorkspaceWhere(scope:Readonly<{ownerId:string;buildProjectId:string;codeProjectId?:string}>): Prisma.CodeProjectWhereInput {
  return {ownerId:scope.ownerId, ...(scope.codeProjectId===undefined?{}:{id:scope.codeProjectId}),
    archivedAt:null,currentVersion:0,visibility:"private",shareToken:null,scopeKind:"personal",
    creationRequestKey:{startsWith:"zb:initial:v1:"},revisions:{none:{}},
    buildProject:{is:{id:scope.buildProjectId,status:"draft",stackId:"tanstack-start-v1",managedBinaryRevisions:{none:{}}}}};
}

/** The immutable homepage key identifies the workspace, not every later turn.
 * Follow-ups must prove an exact consumed initial queue and owner chat row. */
export async function initialOperationAuthorized(client:Pick<Prisma.TransactionClient,"buildRun"|"zoeBuildChatMessage">,scope:Readonly<{ownerId:string;buildProjectId:string;operationId:string}>,creationKey:unknown):Promise<boolean>{
 const original=initialWorkspaceOperationId(creationKey);
 const prefix=`zb:edit:${scope.buildProjectId}:`;
 const id=scope.operationId.slice(prefix.length);
 if(!original||!isZoeOperationUuid(id)||id!==id.toLowerCase()||scope.operationId!==prefix+id)return false;
 if(id===original)return true;
 const row=await readInitialGenerationRequest(client,{ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,operationId:id},"succeeded");
 return !!row&&typeof (row.meta as Record<string,unknown>).submissionSha256==="string";
}
/** A fresh conversation may coexist with saved work. A NEW initial build
 * may not replace any prior admitted generation without reconciliation. */
export async function initialBuildHasPriorWork(client:Pick<Prisma.TransactionClient,"buildRun"|"zoeBuildAgentCheckpoint">,scope:Readonly<{ownerId:string;buildProjectId:string;operationId:string}>):Promise<boolean>{
 const checkpoint=await client.zoeBuildAgentCheckpoint.findFirst({where:{buildProjectId:scope.buildProjectId,userId:scope.ownerId,sourceVersion:0,operationId:{not:scope.operationId}},select:{operationId:true}});
 if(checkpoint)return true;
 return !!await client.buildRun.findFirst({where:{buildProjectId:scope.buildProjectId,operation:"ai_edit",AND:[{meta:{path:["kind"],equals:"zoe-agent-execution-v1"}},{meta:{path:["userId"],equals:scope.ownerId}},{meta:{path:["sourceVersion"],equals:0}},{meta:{path:["initialHandoffStarted"],equals:true}}, {NOT:{meta:{path:["operationId"],equals:scope.operationId}}}]},select:{id:true}});
}
/** The consumed launch must own the unique live execution. A private
 * zero head by itself is not an authorization for candidate IO. */
export async function readActiveInitialWorkspaceExecution(client:Pick<PrismaClient,"codeProject"|"buildRun"|"zoeBuildChatMessage">,scope:Readonly<{ownerId:string;buildProjectId:string;operationId?:string;executionId?:string}>):Promise<boolean>{
 const row=await client.codeProject.findFirst({where:initialWorkspaceWhere(scope),select:{creationRequestKey:true}});
 const operation=initialWorkspaceOperationId(row?.creationRequestKey);
 if(!operation)return false;
 const runs=await client.buildRun.findMany({where:{buildProjectId:scope.buildProjectId,operation:"ai_edit",status:"running",errorCode:null,AND:[{meta:{path:["kind"],equals:"zoe-agent-execution-v1"}},{meta:{path:["userId"],equals:scope.ownerId}},{meta:{path:["sourceVersion"],equals:0}}]},select:{id:true,meta:true},take:2});
 if(runs.length!==1||(scope.executionId!==undefined&&runs[0]!.id!==scope.executionId))return false;
 const operationId=(runs[0]!.meta as Record<string,unknown>|null)?.operationId;
 return typeof operationId==="string"&&(scope.operationId===undefined||scope.operationId===operationId)&&await initialOperationAuthorized(client,{...scope,operationId},row?.creationRequestKey);
}
