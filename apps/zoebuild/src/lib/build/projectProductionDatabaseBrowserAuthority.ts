import "server-only";
import {createHmac} from "node:crypto";
import {databaseBrowserConfiguration} from "./projectDatabaseBrowserConfiguration";
import {assertIndependentRuntimePrivileges,createStandalonePostgresAdminConnect,deriveAppDatabaseNames,observeProductionRuntimeFence} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {configuredStandaloneDatabaseAdmin,createStandaloneDatabaseCredentialResolver,verifyStandaloneDatabaseAdmission,type DatabaseScope,type ProductionDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {configuredStandaloneDatabaseTransport} from "./standaloneDatabaseTransport";
import {projectHostedProductionRuntimeGrant,type HostedProductionRuntimeGrant} from "./hostedProductionRuntimeGrant";
import {browseProjectDatabase,mutateProjectDatabaseRecord} from "./projectDatabaseBrowserQuery";
import {productionRecordMutationReceipt,claimCoordinatedProductionRecordMutation,settleProductionRecordInsert,settleRolledBackProductionRecordMutation,productionAllocationRecoveryBinding,recoverPendingProductionRecordMutation} from "./projectProductionRecordInsertJournal";
import {recoverDetachedProductionRecordMutation} from "./projectProductionDetachedRecovery";
import type {DatabaseRecordMutation} from "./projectDatabaseBrowserContract";
import {observeCrossSessionProductionTransaction,validProductionTransactionProof,readProductionRecoveryCheckpoint} from "./projectProductionTransactionProof";
import type {DatabaseMutationOutcome,ProductionTransactionProof} from "./projectDatabaseRecordEdit";
import {parseProductionDatabaseBrowserRequest,isDatabaseMutation,type DatabaseBrowseResult,type DatabaseBrowserResult,type DatabaseRecordMutationResult} from "./projectDatabaseBrowserContract";
const need=(ok:unknown):void=>{if(!ok)throw Error("DATABASE_BROWSER_UNAVAILABLE");};
/** Find the one active operation, then reuse the full hosted grant projection.
 * No current editor revision, pending runtime, arbitrary resource or fallback. */
async function activeGrant(ownerId:string,projectId:string):Promise<HostedProductionRuntimeGrant>{
 const rows=await prisma.$queryRaw<Array<{operationId:string}>>`SELECT o.id AS "operationId" FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" JOIN "BuildHostedActivation" a ON a."buildProjectId"=b.id JOIN "BuildHostedPublicationOperation" o ON o."buildProjectId"=b.id AND o."targetDeploymentId"=a."deploymentId" AND o."activationToken"=a."activationToken" AND o."expectedGeneration"+1=a.generation WHERE b.id=${projectId} AND c."ownerId"=${ownerId} AND c.visibility='private' AND c."scopeKind"='personal' AND c."archivedAt" IS NULL AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' AND o."requestedByOwnerId"=c."ownerId" AND o.action IN ('publish','rollback') AND o."completedAt" IS NOT NULL AND o."supersededBy" IS NULL AND NOT EXISTS(SELECT 1 FROM "BuildHostedPublicationOperation" pending WHERE pending."buildProjectId"=b.id AND pending."completedAt" IS NULL AND pending."supersededBy" IS NULL) LIMIT 2`;
 if(rows.length!==1)throw Error("DATABASE_BROWSER_UNAVAILABLE");
 const grant=await projectHostedProductionRuntimeGrant(prisma,{ownerId,projectId,operationId:rows[0]!.operationId});
 if(!grant||grant.phase!=="committed"||!grant.activationToken||grant.ownerId!==ownerId||grant.projectId!==projectId||grant.operationId!==rows[0]!.operationId||grant.expiresAtMs<=Date.now())throw Error("DATABASE_BROWSER_UNAVAILABLE");
 return grant;
}
const identity=(g:HostedProductionRuntimeGrant)=>JSON.stringify([g.ownerId,g.projectId,g.hostname,g.operationId,g.sourceOperationId,g.deploymentId,g.fence,g.activationToken,g.sourceVersion,g.artifactHash,g.objectSha256,g.snapshotSha256,g.resourceId,g.allocationId,g.database,g.clusterSystemId]);
type Input={ownerId:string;projectId:string;request:unknown;editMode?:true;confirmed?:true;commandPreparation?:true};
// Fail closed until the private authority's deployment and publication
// concurrency acceptance is complete. This is an operational safeguard,
// not a commercial plan entitlement or a new database credential.
const writesEnabled=()=>process.env.ZOEBUILD_PRODUCTION_RECORD_WRITES_ENABLED==="1";
export async function readCommittedProductionDatabaseBrowser(input:Input):Promise<DatabaseBrowseResult>{
 try{
  const result=await withCommittedBrowser(input,false);if(result.kind!=="tables"&&result.kind!=="rows")throw Error("DATABASE_BROWSER_INVALID");return result;
 }catch(error){
  const {ownerId,projectId,...envelope}=input;
  const parsed=parseProductionDatabaseBrowserRequest({environment:"production",...envelope},true);
  if(parsed?.request.action==="tables"&&!parsed.editMode&&!parsed.confirmed)await recoverDetachedProductionRecordMutation(ownerId,projectId);
  // Reconciliation never grants access to unpublished records.
  throw error;
 }
}
export async function editCommittedProductionDatabaseBrowser(input:Input):Promise<DatabaseRecordMutationResult>{
 const result=await withCommittedBrowser(input,true);if(result.kind==="tables"||result.kind==="rows")throw Error("DATABASE_BROWSER_INVALID");return result;
}
/** Manual record operations only. No credential egress, migration repair,
 * publication or runtime fence changes. A revoked read is discarded. */
async function withCommittedBrowser(input:Input,write:boolean):Promise<DatabaseBrowserResult>{
 const {ownerId,projectId,...envelope}=input;
 const parsed=parseProductionDatabaseBrowserRequest({environment:"production",...envelope},true);
 if(!parsed||isDatabaseMutation(parsed.request)!==write)throw Error("DATABASE_BROWSER_INVALID");
 const request=parsed.request,editing=write||parsed.editMode===true;
 if(editing&&!writesEnabled())throw Error("DATABASE_BROWSER_UNAVAILABLE");
 let stage="committed-grant";
 try{
 const grant=await activeGrant(ownerId,projectId);
 stage="cluster-configuration";
 const admin=configuredStandaloneDatabaseAdmin(),transport=configuredStandaloneDatabaseTransport(process.env);
 if(!transport||grant.clusterSystemId!==admin.fence.applicationSystemId||!grant.activationToken)throw Error("DATABASE_BROWSER_UNAVAILABLE");
 const scope:ProductionDatabaseScope={ownerId,projectId,sourceVersion:grant.sourceVersion,environment:"production"};
 const names=deriveAppDatabaseNames(projectId,"production",grant.allocationId);
 need(names.database===grant.database);
 const authorize=async(candidate:DatabaseScope,purpose:"runtime"|"migration")=>{
  if(purpose!=="runtime"||candidate.ownerId!==ownerId||candidate.projectId!==projectId||candidate.sourceVersion!==scope.sourceVersion||!("environment" in candidate)||candidate.environment!=="production"||"attemptId" in candidate||"snapshotSha256" in candidate)return false;
  try{return (!editing||writesEnabled())&&identity(await activeGrant(ownerId,projectId))===identity(grant);}catch{return false;}
 };
 stage="cluster-admission";
 await verifyStandaloneDatabaseAdmission(prisma,admin);
 need(await authorize(scope,"runtime"));
 const privilegeScope={projectId,environment:"production" as const,allocationId:grant.allocationId};
 stage="runtime-fence";
 need((await observeProductionRuntimeFence(admin.connect,admin.fence,privilegeScope)).state==="open");
 stage="runtime-privileges";
 await assertIndependentRuntimePrivileges(admin.connect,admin.fence,privilegeScope);
 stage="runtime-credential";
 return await createStandaloneDatabaseCredentialResolver(prisma).withCommittedProductionBrowserCredential({scope,fence:admin.fence,resourceId:grant.resourceId,allocationId:grant.allocationId,selection:{operationId:grant.operationId,deploymentId:grant.deploymentId,generation:grant.fence,activationToken:grant.activationToken},authorize},async credential=>{
  need(credential.purpose==="runtime"&&credential.resourceId===grant.resourceId&&credential.database===names.database&&credential.username===names.runtimeRole&&credential.allocationId===grant.allocationId&&credential.clusterSystemId===grant.clusterSystemId);
  need(await authorize(scope,"runtime"));
  stage="runtime-query";
  const connect=createStandalonePostgresAdminConnect({...transport,username:credential.username,password:credential.password});
  // Capture before opening the customer SQL session. If a crash or checkpoint
  // intervenes, later cross-session recovery cannot accept the old proof.
  const readCheckpoint=()=>admin.connect(admin.fence.maintenanceDatabase,s=>readProductionRecoveryCheckpoint(s,grant.clusterSystemId));
  const checkpoint=write?await readCheckpoint():null;
  if(write&&!checkpoint)throw Error("DATABASE_BROWSER_UNAVAILABLE");
  let claimed:ReturnType<typeof productionRecordMutationReceipt>|undefined;
  let settled:DatabaseMutationOutcome|undefined;
  const secret=databaseBrowserConfiguration()?.secret;
  const key=secret&&/^[a-f0-9]{64}$/.test(secret)?createHmac("sha256",Buffer.from(secret,"hex")).update(JSON.stringify(["zoebuild-production-db-edit-v1",identity(grant)])).digest():undefined;
  const recoveryBinding=secret&&/^[a-f0-9]{64}$/.test(secret)?productionAllocationRecoveryBinding(secret,grant):undefined;
  const context=editing?(()=>{
   if(!key||!recoveryBinding)throw Error("DATABASE_BROWSER_UNAVAILABLE");
   // Distinct domain and exact committed publication, including allocation,
   // cluster, activation token and generation. Development tokens cannot pass.
   const claim=async(mutation:DatabaseRecordMutation,proof?:ProductionTransactionProof)=>{
    need(write&&mutation===request&&!claimed&&await authorize(scope,"runtime"));
    if(!validProductionTransactionProof(proof)||!checkpoint||!checkpoint.endsWith(":"+proof.postmaster))throw Error("DATABASE_BROWSER_UNAVAILABLE");
    const receipt=productionRecordMutationReceipt({projectId,ownerId,key,request:mutation});
    if(!await claimCoordinatedProductionRecordMutation(prisma,receipt,{operationId:grant.operationId,deploymentId:grant.deploymentId,generation:grant.fence,activationToken:grant.activationToken!},{binding:recoveryBinding,proof,checkpoint}))return false;
    claimed=receipt;return true;
   };
   const onOutcome=async(outcome:DatabaseMutationOutcome)=>{
    if(!claimed)return;
    need(write&&!settled);
    // Settlement is driven by the original transaction acknowledgement, not
    // by error strings or transport/session-close success. A revoked grant
    // must not prevent recording a rollback that is already proven.
    if(outcome==="committed")await settleProductionRecordInsert(prisma,claimed);
    else if(outcome==="rolled_back")await settleRolledBackProductionRecordMutation(prisma,claimed);
    else throw Error("DATABASE_BROWSER_UNAVAILABLE");
    settled=outcome;
   };
   return {key,production:true as const,authorize:()=>authorize(scope,"runtime"),claimInsert:claim,claimRowMutation:claim,onOutcome,recoverSameSessionOutcome:true as const,requireDurableTransactionProof:true as const};
  })():undefined;
  if(isDatabaseMutation(request)){
   if(!context)throw Error("DATABASE_BROWSER_INVALID");
   const result=await connect(names.database,session=>mutateProjectDatabaseRecord(session,names,request,context));
   const changed=result.kind==="update"?result.updated:result.changed;
   if(changed)need(claimed&&settled==="committed");
   if(claimed&&!changed)need(settled==="rolled_back");
   if(changed)console.info(JSON.stringify({event:"zoebuild-production-record-mutation",action:request.action,projectId,ownerId,sourceVersion:grant.sourceVersion,deploymentId:grant.deploymentId,generation:grant.fence}));
   return result;
  }
  const result=await connect(names.database,async session=>{
   // A normal authorized production browse is a recovery opportunity. No DML
   // is replayed; a missing proof or changed postmaster retains the receipt.
   if(recoveryBinding)await recoverPendingProductionRecordMutation(prisma,{projectId,ownerId,binding:recoveryBinding,authorize:()=>authorize(scope,"runtime"),observe:async(proof,expectedCheckpoint)=>{const outcome=await observeCrossSessionProductionTransaction(session,names,proof);return outcome&&await readCheckpoint()===expectedCheckpoint?outcome:null;}});
   need(await authorize(scope,"runtime"));
   return context?browseProjectDatabase(session,names,request,context):browseProjectDatabase(session,names,request);
  });
  if(parsed.commandPreparation){
   need(result.kind==="rows"&&result.rows.length===0&&!result.more&&result.editing===undefined);
   need(result.kind==="rows"&&(request.action==="rows"&&request.prepareInsert===true?result.target===undefined:result.inserting===undefined));
  }else need(!["target",...(!context?["editing","inserting"]:[])].some(key=>Object.hasOwn(result,key)));
  need(await authorize(scope,"runtime"));
  return result;
 });
 }catch(error){
  // Fixed stage names only: no SQL, record values, credentials or exception text.
  console.warn("[zoebuild database browser]",{environment:"production",stage});
  throw error;
 }
}
