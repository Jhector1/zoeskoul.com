import "server-only";
import {createHash} from "node:crypto";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {lockZoeAgentCommitExecution,ZoeAgentExecutionError,type ZoeAgentCommitExecutionScope} from "./zoeAgentExecution";
import {observeOwnedDevelopmentDatabaseBinding,observeOwnedProductionDatabaseCommandBinding} from "./zoeDatabaseAllocationBinding";
import {requestProjectDatabaseBrowser} from "./projectDatabaseBrowserClient";
import {runDatabaseRecordCommand,type DatabaseCommandClaim,type DatabaseCommandOutcome,type ZoeDatabaseRecordCommand} from "./zoeDatabaseRecordCommand";
// Retain the original receipt field and INSERT digest for already admitted
// operations; all three mutations share one logical-operation exclusion guard.
const conflict=()=>new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
/** Existing recovery-root journal, same operation across worker epochs. The
 * reservation commits BEFORE private authority IO; no platform transaction
 * is held across a call to the independent application database. */
export async function executeDurableDatabaseRecordCommand(client:PrismaClient,scope:ZoeAgentCommitExecutionScope,rootId:string,command:ZoeDatabaseRecordCommand,authorize:()=>Promise<void>,recovering:boolean):Promise<DatabaseCommandOutcome>{
 const production=command.environment==="production";
 const digest=createHash("sha256").update(JSON.stringify([command.action==="insert"?"zoe-database-insert-v1":"zoe-database-record-v1",scope.ownerId,scope.buildProjectId,scope.operationId,scope.baseVersion,command])).digest("hex");
 const readRoot=async(tx:Prisma.TransactionClient)=>{
  await lockZoeAgentCommitExecution(tx,scope);
  // Lock the exact root even after the original worker epoch has ended.
  const roots=await tx.$queryRaw<Array<{meta:unknown}>>`SELECT meta FROM "BuildRun" WHERE id=${rootId} AND "buildProjectId"=${scope.buildProjectId} AND operation='ai_edit' FOR UPDATE`;
  const m=roots[0]?.meta;
  if(roots.length!==1||!m||typeof m!=="object"||Array.isArray(m))throw conflict();
  const meta=m as Record<string,unknown>;
  if(meta.kind!=="zoe-agent-execution-v1"||meta.userId!==scope.ownerId||meta.operationId!==scope.operationId||meta.sourceVersion!==scope.baseVersion||meta.recoveryRoot!==rootId)throw conflict();
  if(!Object.hasOwn(meta,"databaseInsertReceipt"))return null;
  const receipt=meta.databaseInsertReceipt;
  if(!receipt||typeof receipt!=="object"||Array.isArray(receipt))throw conflict();
  const r=receipt as Record<string,unknown>;
  if(Object.keys(r).sort().join(",")!=="digest,state"||r.digest!==digest||!(r.state==="pending"||r.state==="succeeded"||r.state==="rejected"))throw conflict();
  return r.state;
 };
 const claim=async():Promise<DatabaseCommandClaim>=>{
  await authorize();
  return client.$transaction(async tx=>{
   const state=await readRoot(tx);if(state)return state;
   // A recovered legacy/uncertain execution with no reservation is not a
   // fresh authorization. Never convert it into a new data mutation.
   if(recovering||rootId!==scope.executionId)return "pending";
   // Also reject a second root for the same logical operation. A fresh HTTP
   // request or a new execution epoch is not a second insertion authorization.
   const prior=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "BuildRun" WHERE "buildProjectId"=${scope.buildProjectId} AND operation='ai_edit' AND id<>${rootId} AND meta->>'kind'='zoe-agent-execution-v1' AND meta->>'userId'=${scope.ownerId} AND meta->>'operationId'=${scope.operationId} AND meta ? 'databaseInsertReceipt' LIMIT 1`;
   if(prior.length)return "pending";

   const changed=await tx.$executeRaw`UPDATE "BuildRun" SET meta=meta||${JSON.stringify({databaseInsertReceipt:{digest,state:"pending"}})}::jsonb,"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${rootId} AND NOT (meta ? 'databaseInsertReceipt')`;
   if(changed!==1)throw conflict();return "claimed";
  },{isolationLevel:"ReadCommitted"});
 };
 const settle=async(state:"succeeded"|"rejected")=>{
  await authorize();await client.$transaction(async tx=>{
   const current=await readRoot(tx);if(current===state)return;if(current!=="pending")throw conflict();
   const changed=await tx.$executeRaw`UPDATE "BuildRun" SET meta=meta||${JSON.stringify({databaseInsertReceipt:{digest,state}})}::jsonb,"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${rootId} AND meta->'databaseInsertReceipt'->>'digest'=${digest} AND meta->'databaseInsertReceipt'->>'state'='pending'`;
   if(changed!==1)throw conflict();
  },{isolationLevel:"ReadCommitted"});
 };
 const bound={ownerId:scope.ownerId,projectId:scope.buildProjectId,sourceVersion:scope.baseVersion};
 return runDatabaseRecordCommand(command,{claim,settle,authorize,observe:()=>production?observeOwnedProductionDatabaseCommandBinding(client,bound):observeOwnedDevelopmentDatabaseBinding(client,bound),request:(request,recordCommandBinding)=>requestProjectDatabaseBrowser(production?{ownerId:bound.ownerId,projectId:bound.projectId,environment:"production",request,...(request.action==="rows"?{editMode:true,commandPreparation:true}:{confirmed:true})}:{ownerId:bound.ownerId,projectId:bound.projectId,request,recordCommandBinding})});
}

export const executeDurableDatabaseInsert=executeDurableDatabaseRecordCommand;
