import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";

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

/** The original consumed launch must own the unique live execution. A private
 * zero head by itself is not an authorization for candidate IO. */
export async function readActiveInitialWorkspaceExecution(client:Pick<PrismaClient,"codeProject"|"buildRun">,scope:Readonly<{ownerId:string;buildProjectId:string;operationId?:string;executionId?:string}>):Promise<boolean>{
 const row=await client.codeProject.findFirst({where:initialWorkspaceWhere(scope),select:{creationRequestKey:true}});
 const operation=initialWorkspaceOperationId(row?.creationRequestKey);
 if(!operation)return false;
 const operationId=`zb:edit:${scope.buildProjectId}:${operation}`;
 if(scope.operationId!==undefined&&scope.operationId!==operationId)return false;
 const runs=await client.buildRun.findMany({where:{buildProjectId:scope.buildProjectId,operation:"ai_edit",status:"running",errorCode:null,AND:[{meta:{path:["kind"],equals:"zoe-agent-execution-v1"}},{meta:{path:["userId"],equals:scope.ownerId}},{meta:{path:["operationId"],equals:operationId}},{meta:{path:["sourceVersion"],equals:0}}]},select:{id:true},take:2});
 return runs.length===1&&(scope.executionId===undefined||runs[0]!.id===scope.executionId);
}
