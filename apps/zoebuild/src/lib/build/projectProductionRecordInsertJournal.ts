import {createHash,createHmac} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import type {ProductionTransactionProof,DatabaseMutationOutcome} from "./projectDatabaseRecordEdit";
import {validProductionTransactionProof,validProductionRecoveryCheckpoint} from "./projectProductionTransactionProof";
import type {DatabaseRecordInsert,DatabaseRecordMutation} from "./projectDatabaseBrowserContract";
// The journal awaits tagged queries; it does not need Prisma-specific promise methods.
type Client={ $queryRaw<T=unknown>(parts:TemplateStringsArray,...values:unknown[]):PromiseLike<T> };
type Receipt={id:string;projectId:string;ownerId:string;binding:string;requestMac:string};
/** Reuse the platform's durable mutation reservation pattern. The request MAC
 * is keyed: neither record values nor dictionary-testable hashes are retained.
 * No transaction spans the independent platform and customer clusters. */
export function productionRecordInsertReceipt(input:{projectId:string;ownerId:string;key:Buffer;request:DatabaseRecordInsert}):Receipt{
 const {projectId,ownerId,key,request}=input;
 return {id:createHash("sha256").update(request.token).digest("hex"),projectId,ownerId,binding:createHmac("sha256",key).update("zoebuild-production-insert-binding-v1").digest("hex"),requestMac:createHmac("sha256",key).update(JSON.stringify(["zoebuild-production-insert-request-v1",request])).digest("hex")};
}
type Evidence={binding:string;proof:ProductionTransactionProof;checkpoint:string};
/** Receipt recovery authority is the exact owned production allocation, not
 * the transient active deployment. No mutation token uses this key. */
export function productionAllocationRecoveryBinding(secret:string,scope:{ownerId:string;projectId:string;resourceId:string;allocationId:string;clusterSystemId:string;database:string}):string{
 if(!/^[a-f0-9]{64}$/.test(secret)||! /^[a-f0-9]{32}$/.test(scope.allocationId)||! /^[0-9]{1,20}$/.test(scope.clusterSystemId))throw Error("DATABASE_BROWSER_UNAVAILABLE");
 return createHmac("sha256",Buffer.from(secret,"hex")).update(JSON.stringify(["zoebuild-production-allocation-recovery-v1",scope.ownerId,scope.projectId,scope.resourceId,scope.allocationId,scope.clusterSystemId,scope.database])).digest("hex");
}
export async function claimProductionRecordInsert(client:Client,r:Receipt,evidence?:Evidence):Promise<boolean>{
 if(evidence&&(!/^[a-f0-9]{64}$/.test(evidence.binding)||!validProductionTransactionProof(evidence.proof)||!validProductionRecoveryCheckpoint(evidence.checkpoint)||!evidence.checkpoint.endsWith(":"+evidence.proof.postmaster)))throw Error("DATABASE_BROWSER_UNAVAILABLE");
 const rows=evidence?await client.$queryRaw<Array<{id:string}>>`INSERT INTO "BuildProductionRecordInsertReceipt" ("id","buildProjectId","actorUserId","binding","requestMac","state","recoveryBinding","transactionProof") VALUES (${r.id},${r.projectId},${r.ownerId},${r.binding},${r.requestMac},'dispatching',${evidence.binding},${JSON.stringify({proof:evidence.proof,checkpoint:evidence.checkpoint})}) ON CONFLICT ("id") DO NOTHING RETURNING id`:await client.$queryRaw<Array<{id:string}>>`INSERT INTO "BuildProductionRecordInsertReceipt" ("id","buildProjectId","actorUserId","binding","requestMac","state") VALUES (${r.id},${r.projectId},${r.ownerId},${r.binding},${r.requestMac},'dispatching') ON CONFLICT ("id") DO NOTHING RETURNING id`;
 if(rows.length>1||rows.length===1&&rows[0]?.id!==r.id)throw Error("DATABASE_BROWSER_UNAVAILABLE");
 return rows.length===1;
}
/** Only the original dispatch may settle after its independent SQL COMMIT
 * was acknowledged. Retained receipts never permit replay or TTL reset.
 * Receipts are not used to infer that an unconfirmed row exists. */
export async function settleProductionRecordInsert(client:Client,r:Receipt):Promise<void>{
 const rows=await client.$queryRaw<Array<{id:string}>>`UPDATE "BuildProductionRecordInsertReceipt" SET "state"='succeeded',"completedAt"=CURRENT_TIMESTAMP WHERE id=${r.id} AND "buildProjectId"=${r.projectId} AND "actorUserId"=${r.ownerId} AND "binding"=${r.binding} AND "requestMac"=${r.requestMac} AND "state"='dispatching' RETURNING id`;
 if(rows.length!==1||rows[0]?.id!==r.id)throw Error("DATABASE_BROWSER_UNAVAILABLE");
}

/** The original session acknowledged ROLLBACK before any COMMIT attempt.
 * This is a terminal consumed receipt, not permission to redispatch it. */
export async function settleRolledBackProductionRecordMutation(client:Client,r:Receipt):Promise<void>{
 const rows=await client.$queryRaw<Array<{id:string}>>`UPDATE "BuildProductionRecordInsertReceipt" SET "state"='rolled_back',"completedAt"=CURRENT_TIMESTAMP WHERE id=${r.id} AND "buildProjectId"=${r.projectId} AND "actorUserId"=${r.ownerId} AND "binding"=${r.binding} AND "requestMac"=${r.requestMac} AND "state"='dispatching' RETURNING id`;
 if(rows.length!==1||rows[0]?.id!==r.id)throw Error("DATABASE_BROWSER_UNAVAILABLE");
}

// The C2A table is the existing durable receipt store. Reuse it for all manual
// record operations; insert IDs keep their already accepted token identity.
// Update/delete IDs are keyed, domain-separated and include the exact request.
export function productionRecordMutationReceipt(input:{projectId:string;ownerId:string;key:Buffer;request:DatabaseRecordMutation}):Receipt{
 const {projectId,ownerId,key,request}=input;
 if(request.action==="insert")return productionRecordInsertReceipt({...input,request});
 const mac=createHmac("sha256",key).update(JSON.stringify(["zoebuild-production-record-request-v1",request])).digest("hex");
 return {id:createHmac("sha256",key).update("zoebuild-production-record-id-v1:"+mac).digest("hex"),projectId,ownerId,binding:createHmac("sha256",key).update("zoebuild-production-record-binding-v1").digest("hex"),requestMac:mac};
}
/** Must run within the caller's short SERIALIZABLE platform transaction.
 * A real row version write (not just SELECT FOR UPDATE) makes concurrent
 * snapshot transactions conflict even if their snapshots predate the wait.
 * No customer SQL or remote calls occur while holding this platform lock. */
async function lockPublicationMutationGate(tx:Client,projectId:string):Promise<void>{
 const rows=await tx.$queryRaw<Array<{id:string}>>`UPDATE "BuildProject" SET "updatedAt"="updatedAt" WHERE id=${projectId} RETURNING id`;
 if(rows.length!==1||rows[0]?.id!==projectId)throw Error("DATABASE_BROWSER_UNAVAILABLE");
}
/** Used by canonical publication enqueue/begin before persisting new intent.
 * An ambiguous receipt never expires or silently permits a new publication. */
export async function publicationMutationGateAvailable(tx:Client,projectId:string):Promise<boolean>{
 await lockPublicationMutationGate(tx,projectId);
 const rows=await tx.$queryRaw<Array<{busy:boolean}>>`SELECT EXISTS(SELECT 1 FROM "BuildProductionRecordInsertReceipt" WHERE "buildProjectId"=${projectId} AND "state"='dispatching') AS busy`;
 if(rows.length!==1||typeof rows[0]?.busy!=="boolean")throw Error("DATABASE_BROWSER_UNAVAILABLE");
 return !rows[0].busy;
}
/** Availability for an exact publication intent. Unpublishing revokes access,
 * never admits a replacement or clears an unresolved receipt. Always acquire
 * the same serialized project gate even for a revocation. */
export async function publicationMutationGateAllows(tx:Client,projectId:string,action:"publish"|"rollback"|"select"|"unpublish"):Promise<boolean>{
 const available=await publicationMutationGateAvailable(tx,projectId);
 return available||action==="unpublish";
}
type Selection={operationId:string;deploymentId:string;generation:string;activationToken:string};
/** Reserve before the customer DML, and commit the reservation independently.
 * Publication commands and mutation receipts use the same project row gate.
 * The committed selection is checked again inside the reservation transaction.
 * A conflicting or unknown transaction must not be automatically retried. */
export async function claimCoordinatedProductionRecordMutation(client:Pick<PrismaClient,"$transaction">,r:Receipt,selection:Selection,evidence?:Evidence):Promise<boolean>{
 return client.$transaction(async tx=>{
  if(!await publicationMutationGateAvailable(tx,r.projectId))return false;
  const rows=await tx.$queryRaw<Array<{allowed:boolean}>>`SELECT EXISTS(SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" JOIN "BuildHostedActivation" a ON a."buildProjectId"=b.id JOIN "BuildHostedPublicationOperation" o ON o."buildProjectId"=b.id AND o.id=${selection.operationId} WHERE b.id=${r.projectId} AND c."ownerId"=${r.ownerId} AND c.visibility='private' AND c."scopeKind"='personal' AND c."archivedAt" IS NULL AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' AND a.generation::text=${selection.generation} AND a."deploymentId"=${selection.deploymentId} AND a."activationToken"=${selection.activationToken} AND o."requestedByOwnerId"=c."ownerId" AND o.action IN ('publish','rollback') AND o."completedAt" IS NOT NULL AND o."supersededBy" IS NULL AND o."expectedGeneration"+1=a.generation AND o."targetDeploymentId"=a."deploymentId" AND o."activationToken"=a."activationToken" AND NOT EXISTS(SELECT 1 FROM "BuildHostedPublicationOperation" pending WHERE pending."buildProjectId"=b.id AND pending."completedAt" IS NULL AND pending."supersededBy" IS NULL) AND NOT EXISTS(SELECT 1 FROM "BuildRun" q WHERE q."buildProjectId"=b.id AND q.provider IN ('zoebuild-hosted-publication-command-v1','zoebuild-hosted-management-command-v1') AND q.operation='deploy' AND q.status IN ('queued','running'))) AS allowed`;
  if(rows.length!==1||typeof rows[0]?.allowed!=="boolean")throw Error("DATABASE_BROWSER_UNAVAILABLE");
  if(!rows[0].allowed)return false;
  return claimProductionRecordInsert(tx,r,evidence);
 },{isolationLevel:"Serializable"});
}

export async function recoverPendingProductionRecordMutation(client:Client,input:{projectId:string;ownerId:string;binding:string;observe:(proof:ProductionTransactionProof,checkpoint:string)=>Promise<DatabaseMutationOutcome|null>;authorize:()=>Promise<boolean>}):Promise<boolean>{
 if(!/^[a-f0-9]{64}$/.test(input.binding)||!await input.authorize())return false;
 const rows=await client.$queryRaw<Array<{id:string;transactionProof:string}>>`SELECT id,"transactionProof" FROM "BuildProductionRecordInsertReceipt" WHERE "buildProjectId"=${input.projectId} AND "actorUserId"=${input.ownerId} AND "recoveryBinding"=${input.binding} AND "state"='dispatching' LIMIT 2`;
 if(rows.length!==1||typeof rows[0]?.id!=="string"||! /^[a-f0-9]{64}$/.test(rows[0].id)||typeof rows[0].transactionProof!=="string")return false;
 const row=rows[0];let evidence:unknown;try{evidence=JSON.parse(row.transactionProof);}catch{return false;}
 if(!evidence||typeof evidence!=="object"||Object.keys(evidence).length!==2)return false;
 const {proof,checkpoint}=evidence as {proof?:unknown;checkpoint?:unknown};
 if(!validProductionTransactionProof(proof)||!validProductionRecoveryCheckpoint(checkpoint)||!checkpoint.endsWith(":"+proof.postmaster))return false;
 const outcome=await input.observe(proof,checkpoint);
 if((outcome!=="committed"&&outcome!=="rolled_back")||!await input.authorize())return false;
 // Compare the exact persisted proof, current binding and unresolved state.
 // Concurrent recovery can win once; zero updated rows is not new dispatch.
 const state=outcome==="committed"?"succeeded":"rolled_back";
 const settled=await client.$queryRaw<Array<{id:string}>>`UPDATE "BuildProductionRecordInsertReceipt" SET "state"=${state},"completedAt"=CURRENT_TIMESTAMP WHERE id=${row.id} AND "buildProjectId"=${input.projectId} AND "actorUserId"=${input.ownerId} AND "recoveryBinding"=${input.binding} AND "transactionProof"=${row.transactionProof} AND "state"='dispatching' RETURNING id`;
 if(settled.length>1||settled.length===1&&settled[0]?.id!==row.id)throw Error("DATABASE_BROWSER_UNAVAILABLE");
 return settled.length===1;
}
