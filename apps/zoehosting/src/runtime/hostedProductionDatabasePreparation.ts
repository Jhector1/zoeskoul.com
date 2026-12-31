import {databaseAuthority,currentTask} from "../authority/admission";
import {publicationKey} from "@zoeskoul/storage-core/keys";
import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import "server-only";
import {privateWorkerAdmissionTicket} from "../authority/admission";
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {initialProductionRuntimeFenceBinding,observeProductionRuntimeFence,type Prisma,type PrismaClient} from "@zoeskoul/db";
import {createRegisteredProductionBuildJob} from "@zoeskoul/build-preparation";
import {configuredStandaloneDatabaseAdmin,createStandaloneDatabaseCredentialResolver,createStandaloneDatabaseJournal,ensureProductionDatabase,readOwnedProductionDatabaseBinding,verifyStandaloneDatabaseAdmission,type ProductionDatabaseScope,type DevelopmentDatabaseCredential} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {resolveAuthorityPlatformIdentity} from "../../../zoebuild/scripts/zoebuild-worker-platform-identity.cjs";
import {checkV1Feature} from "../../../zoebuild/src/lib/billing/v1FeatureAccess";
import {projectReader} from "../authority/source";
import {productionHostedScope} from "../authority/hostedProductionPolicy";
import {beginHostedPublication,completeHostedPublication,type HostedPublicationRecord} from "../publication/hostedPublicationExecutor";
import type {PendingHostedPublication,HostedPublicationTarget} from "@zoeskoul/hosting-core/hostedPublicationRecovery";
import type {TanstackPublishArtifactReference} from "../../../zoebuild/src/lib/build/tanstackPublishArtifact";
import {configuredStandaloneDatabaseTransport,type StandaloneDatabaseTransport} from "../../../zoebuild/src/lib/build/standaloneDatabaseTransport";
import {expectedStandaloneDevelopmentHistory} from "../../../zoebuild/src/lib/build/standaloneDevelopmentSchemaAdmission";
import {compileInitialAdditiveMigrations,compileOnlineProductionMigrations} from "../../../zoebuild/src/lib/build/standaloneAdditiveMigrationPolicy";
import {applyProductionInitialMigration,applyProductionOnlineMigration} from "../../../zoebuild/src/lib/build/standaloneProductionInitialMigration";
import {parseExpectedMigrationHistory,reconcileProductionMigrationHistory,reopenProductionMigrationRuntime,verifyOpenProductionMigrationRuntime} from "../../../zoebuild/src/lib/build/standaloneVerificationMigrationJournal";
import {invokeHostedPrivateRuntime,type HostedDependencySource} from "./privatePublishControl";
import {encodeFencedOperationHeader} from "../publication/hostedFencedProtocol";
import {snapshotHostedBundle,type HostedBundle} from "../publication/verifiedHostedBundle";
import {readSupersessionPredecessor} from "../publication/hostedPublicationSupersession";
import {hostedPublicationRequiresDatabase} from "../publication/hostedPublicationArchitecture";

const PROVIDER="zoebuild-hosted-production-database-v1";
const RUNTIME_PROVIDER="zoebuild-hosted-private-runtime-v1";
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const SHA=/^[a-f0-9]{64}$/;

/** Claim the unique runtime BuildRun before any provider work. Ordinary
 * dispatch never reopens a prior claim. The explicit recovery path may reopen
 * only the exact terminal failed claim for this operation, identity and
 * metadata using a CAS update. */
async function claimHostedRuntimeRun(client:PrismaClient,input:Readonly<{
  id:string;buildProjectId:string;operation:"deploy";provider:string;sourceVersion:number;
  meta:Prisma.InputJsonObject;summary:string;failedErrorCode:string;
}>,reopenFailedClaim:boolean,duplicateMessage:string){
  const run={id:input.id,buildProjectId:input.buildProjectId,operation:input.operation,provider:input.provider,sourceVersion:input.sourceVersion};
  if(reopenFailedClaim){
    const prior=await client.buildRun.findUnique({
      where:{id:input.id},
      select:{id:true,buildProjectId:true,operation:true,provider:true,sourceVersion:true,status:true,errorCode:true,completedAt:true,meta:true},
    });
    if(prior){
      const exact=prior.id===input.id&&prior.buildProjectId===input.buildProjectId&&prior.operation===input.operation&&
        prior.provider===input.provider&&prior.sourceVersion===input.sourceVersion&&
        prior.status==="failed"&&prior.errorCode===input.failedErrorCode&&prior.completedAt instanceof Date&&
        isDeepStrictEqual(prior.meta,input.meta);
      if(!exact)throw Error(duplicateMessage);
      const reopened=await client.buildRun.updateMany({
        where:{...run,status:"failed",errorCode:input.failedErrorCode,completedAt:prior.completedAt,meta:{equals:input.meta}},
        data:{status:"running",startedAt:new Date(),completedAt:null,errorCode:null,summary:input.summary},
      });
      if(reopened.count!==1)throw Error(duplicateMessage);
      return;
    }
  }
  try{await client.buildRun.create({data:{...run,status:"running" as const,errorCode:null,completedAt:null,meta:input.meta,startedAt:new Date(),summary:input.summary},select:{id:true}});}
  catch(error){if(error&&typeof error==="object"&&"code" in error&&error.code==="P2002")throw Error(duplicateMessage);throw error;}
}
type Input=Extract<PendingHostedPublication,{target:HostedPublicationTarget}> & Readonly<{ownerId:string}>;
// Keep the embedded path unchanged. Only private publication work uses the
// restricted lock, with the exact command and admission from this async task.
function readPublicationBinding(client:PrismaClient,scope:ProductionDatabaseScope,fence:Parameters<typeof readOwnedProductionDatabaseBinding>[2],resourceId:string,input:Input,ref:TanstackPublishArtifactReference){
 const ticket=privateWorkerAdmissionTicket();
 if(!ticket){
  if(process.env.ZOEHOSTING_PROCESS==="worker")throw Error("HOSTING_DATABASE_BINDING_ADMISSION_REQUIRED");
  return readOwnedProductionDatabaseBinding(client,scope,fence,resourceId);
 }
 return readOwnedProductionDatabaseBinding(client,scope,fence,resourceId,{ticket,operationId:input.operationId,snapshotSha256:ref.snapshotSha256,expectedGeneration:input.expectedGeneration.toString()});
}
type PreparationDiagnostic="HOSTED_PREPARATION_IDENTITY_INVALID"|"HOSTED_PREPARATION_SCOPE_DENIED"|"HOSTED_PREPARATION_SOURCE_UNAVAILABLE"|"HOSTED_PREPARATION_SNAPSHOT_MISMATCH"|"HOSTED_PREPARATION_TRANSPORT_UNAVAILABLE"|"HOSTED_PREPARATION_PRIOR_RECEIPT_INVALID"|"HOSTED_PREPARATION_PRIOR_BINDING_INVALID";
function need(value:unknown,diagnostic?:PreparationDiagnostic):asserts value{if(!value)throw Error(diagnostic??"HOSTED_PRODUCTION_DATABASE_PREPARATION_DENIED");}

function hostedPreparationScope(client:PrismaClient,input:Input,env:Readonly<Record<string,string|undefined>>){
 const {ownerId,projectId,operationId,expectedGeneration,action,target}=input;
 const identity=currentTask()||env.ZOEHOSTING_PROCESS==="worker"
  ?{database:platformPostgres.database,port:platformPostgres.port,role:"zoehosting_worker"}
  :resolveAuthorityPlatformIdentity(env),systemId=env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID??"";
 need(env.NODE_ENV==="production"&&identity?.role&&identity.database==="zoeskoul"&&expectedGeneration>=0n&&action==="publish"&&[ownerId,projectId,operationId,target.deploymentId].every(x=>ID.test(x))&&Number.isSafeInteger(target.sourceVersion)&&target.sourceVersion>0&&[target.artifactHash,target.objectSha256].every(x=>SHA.test(x))&&/^\d{1,20}$/.test(systemId),"HOSTED_PREPARATION_IDENTITY_INVALID");
 const where={id:projectId,stackId:"tanstack-start-v1",status:{not:"archived" as const},codeProject:{ownerId,currentVersion:target.sourceVersion,archivedAt:null}};
 const operationWhere={id:operationId,buildProjectId:projectId,requestedByOwnerId:ownerId,expectedGeneration,action,targetDeploymentId:target.deploymentId,targetSourceVersion:target.sourceVersion,targetArtifactHash:target.artifactHash,targetObjectSha256:target.objectSha256,completedAt:null,supersededBy:null,activationToken:null};
 const checkScope=async(databaseRequired:boolean)=>{
  if(!productionHostedScope(projectId,ownerId,env))return false;
  const [actual]=await client.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()=${identity.database} AND current_schema()='public' AND inet_server_port()=${identity.port} AND current_user=${identity.role} AND session_user=${identity.role} AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${systemId} FROM pg_control_system()) AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261211223000_zoebuild_production_database_journal' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok`;
  if(actual?.ok!==true||await checkV1Feature(ownerId,"publish")||databaseRequired&&await checkV1Feature(ownerId,"database"))return false;
  const p=await client.buildProject.findFirst({where,select:{id:true,hostedActivation:{select:{generation:true,deploymentId:true}}}});
  return !!p&&(p.hostedActivation?.generation??0n)===expectedGeneration;
 };
 return {checkScope,pending:async(databaseRequired:boolean)=>await checkScope(databaseRequired)&&!!await client.buildHostedPublicationOperation.findFirst({where:operationWhere,select:{id:true}})};
}

/** The verified artifact and exact owner/revision must
 * agree with the canonical saved workspace. Persist the existing publication
 * operation and a unique migration claim before any external database change.
 * Neither a successful claim nor an initialized schema authorizes public serving.
 * Ambiguous provisioning or DDL stays pending; never retry initial SQL. */
export async function prepareOwnedHostedProductionDatabase(client:PrismaClient,input:Input,ref:TanstackPublishArtifactReference,env:Readonly<Record<string,string|undefined>>=process.env,supersedes?:string):Promise<HostedPublicationRecord>{
 const {ownerId,projectId,operationId}=input;
 const target=Object.freeze({...input.target});
 const intent=Object.freeze({...input,target});
 need(ref.ownerId===ownerId&&ref.buildProjectId===projectId&&ref.sourceVersion===target.sourceVersion&&ref.artifactSha256===target.artifactHash&&ref.objectSha256===target.objectSha256&&SHA.test(ref.snapshotSha256));
 const {checkScope,pending:checkPending}=hostedPreparationScope(client,intent,env);
 need(await checkScope(false),"HOSTED_PREPARATION_SCOPE_DENIED");
 const saved=await projectReader(client,ownerId,projectId).getOwnedBuildProject(ownerId,projectId);
 need(saved?.specification&&saved.buildProjectId===projectId&&saved.sourceVersion===target.sourceVersion&&saved.status!=="archived"&&saved.stackId==="tanstack-start-v1","HOSTED_PREPARATION_SOURCE_UNAVAILABLE");
 const request=createRegisteredProductionBuildJob({workspace:saved.workspace,buildProjectId:projectId,specification:saved.specification,sourceVersion:target.sourceVersion},{detachedTransport:true});
 need(createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]})).digest("hex")===ref.snapshotSha256,"HOSTED_PREPARATION_SNAPSHOT_MISMATCH");
 // Never treat a missing Prisma configuration as a database-free application
 // when the saved specification or registered full-stack profile requires it.
 const databaseRequired=hostedPublicationRequiresDatabase(saved.specification.requirements.database,request.files);
 const history=databaseRequired?expectedStandaloneDevelopmentHistory(request.files):[];
 const predecessor=supersedes?await readSupersessionPredecessor(client,{ownerId,projectId},supersedes,target.sourceVersion):null;
 if(supersedes)need(input.expectedGeneration===0n&&predecessor&&(predecessor.evidence.kind==="database")===databaseRequired&&(predecessor.evidence.kind!=="database"||isDeepStrictEqual(predecessor.evidence.history,history)));
 if(databaseRequired&&input.expectedGeneration===0n&&!supersedes)compileInitialAdditiveMigrations(request.files,history);
 if(databaseRequired)need(configuredStandaloneDatabaseTransport(env),"HOSTED_PREPARATION_TRANSPORT_UNAVAILABLE");
 const admin=databaseRequired?configuredStandaloneDatabaseAdmin(env):null;
 if(admin)await verifyStandaloneDatabaseAdmission(client,admin);
 need(await checkScope(databaseRequired),"HOSTED_PREPARATION_SCOPE_DENIED");
 // Read the canonical production allocation and actual suspended role before
 // replacing the journal. The new durable claim below rechecks the full history
 // and ACLs while the same fence remains held.
 if(admin&&predecessor){
  need(predecessor.evidence.kind==="database");
  const scope:ProductionDatabaseScope={ownerId,projectId,sourceVersion:target.sourceVersion,environment:"production"};
  const binding=await readPublicationBinding(client,scope,admin.fence,predecessor.evidence.binding.resourceId,input,ref);
  need(isDeepStrictEqual(binding,predecessor.evidence.binding));
  const observed=await observeProductionRuntimeFence(admin.connect,admin.fence,{projectId,allocationId:binding.allocationId});
  need(observed.state==="suspended"&&observed.binding===initialProductionRuntimeFenceBinding(projectId,binding.allocationId)&&await checkScope(databaseRequired));
 }
 // Reject incompatible history before consuming the publication operation.
 // The subsequent durable claim and exact SQL history check fence execution.
 const previous=input.expectedGeneration>0n?await client.buildRun.findFirst({where:{buildProjectId:projectId,operation:"migrate",provider:PROVIDER,status:"succeeded",completedAt:{not:null},errorCode:null,id:{not:`hosted-db:${operationId}`}},orderBy:[{createdAt:"desc"},{id:"desc"}],select:{meta:true}}):null;
 const prior=previous?.meta;
 const baseline=prior&&typeof prior==="object"&&!Array.isArray(prior)?parseExpectedMigrationHistory(prior.history):null;
 if(input.expectedGeneration>0n){
  need(prior&&typeof prior==="object"&&!Array.isArray(prior)&&prior.kind===PROVIDER&&prior.ownerId===ownerId&&prior.runtime==="not-admitted"&&prior.databaseRequired===databaseRequired,"HOSTED_PREPARATION_PRIOR_RECEIPT_INVALID");
  if(databaseRequired){
   need(baseline&&prior.binding&&typeof prior.binding==="object"&&!Array.isArray(prior.binding)&&typeof prior.binding.resourceId==="string","HOSTED_PREPARATION_PRIOR_BINDING_INVALID");
   if(!isDeepStrictEqual(baseline,history))compileOnlineProductionMigrations(request.files,baseline,history);
  }else need(prior.binding===null&&Array.isArray(prior.history)&&prior.history.length===0,"HOSTED_PREPARATION_PRIOR_BINDING_INVALID");
 }
 const publication=await (supersedes?beginHostedPublication(client,intent,{supersedes}):beginHostedPublication(client,intent));
 need(publication.state==="pending");
 const meta={kind:PROVIDER,ownerId,operationId,deploymentId:target.deploymentId,snapshotSha256:ref.snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256,databaseRequired,history:history.map(m=>({name:m.name,checksum:m.checksum}))};
 const run={id:`hosted-db:${operationId}`,buildProjectId:projectId,operation:"migrate" as const,provider:PROVIDER,sourceVersion:target.sourceVersion,status:"running" as const,errorCode:null,completedAt:null};
 const pending=async()=>checkPending(databaseRequired);
 need(await pending());
 // Unique ID is the cross-process dispatch claim. No upsert or retry after a
 // lost response, and no claim for any different operation or saved revision.
 await client.buildRun.create({data:{...run,meta,startedAt:new Date(),summary:input.expectedGeneration===0n?"Prepare first hosted publication database":"Verify retained hosted publication database"},select:{id:true}});
 const authorize=async()=>await pending()&&!!await client.buildRun.findFirst({where:{...run,meta:{equals:meta}},select:{id:true}});
 need(await authorize());
 let binding:Awaited<ReturnType<typeof readOwnedProductionDatabaseBinding>>|null=null;
 if(admin&&predecessor){
  need(predecessor.evidence.kind==="database");
  const scope:ProductionDatabaseScope={ownerId,projectId,sourceVersion:target.sourceVersion,environment:"production"};
  binding=await readPublicationBinding(client,scope,admin.fence,predecessor.evidence.binding.resourceId,input,ref);
  need(isDeepStrictEqual(binding,predecessor.evidence.binding)&&await authorize());
  // Exact initial suspension and SQL history are independently verified by
  // the existing database-local fence and ACL reconciliation primitive.
  await reconcileProductionMigrationHistory({scope,admin,database:binding.database,allocationId:binding.allocationId,fenceBinding:initialProductionRuntimeFenceBinding(projectId,binding.allocationId),authorize,history});
 }else if(admin&&input.expectedGeneration===0n){
  const scope:ProductionDatabaseScope={ownerId,projectId,sourceVersion:target.sourceVersion,environment:"production"};
  const ready=await ensureProductionDatabase({scope,journal:createStandaloneDatabaseJournal(databaseAuthority(client)),connect:admin.connect,fence:admin.fence,authorize:async candidate=>candidate.ownerId===ownerId&&candidate.projectId===projectId&&candidate.sourceVersion===scope.sourceVersion&&await authorize()});
  binding=await readPublicationBinding(client,scope,admin.fence,ready.resourceId,input,ref);
  const fenceBinding=initialProductionRuntimeFenceBinding(projectId,binding.allocationId);
  const migration={scope,admin,database:binding.database,allocationId:binding.allocationId,fenceBinding,authorize};
  await applyProductionInitialMigration({...migration,baseline:[],target:history,files:request.files});
  need(await authorize());
  await reconcileProductionMigrationHistory({...migration,history});
 }else if(admin){
  need(baseline&&prior&&typeof prior==="object"&&!Array.isArray(prior)&&prior.binding&&typeof prior.binding==="object"&&!Array.isArray(prior.binding)&&typeof prior.binding.resourceId==="string");
  const scope:ProductionDatabaseScope={ownerId,projectId,sourceVersion:target.sourceVersion,environment:"production"};
  binding=await readPublicationBinding(client,scope,admin.fence,prior.binding.resourceId,input,ref);
  need(isDeepStrictEqual(binding,prior.binding)&&await authorize());
  const migration={scope,admin,database:binding.database,allocationId:binding.allocationId,fenceBinding:initialProductionRuntimeFenceBinding(projectId,binding.allocationId),authorize};
  if(!isDeepStrictEqual(baseline,history))await applyProductionOnlineMigration({...migration,baseline,target:history,files:request.files});
  await verifyOpenProductionMigrationRuntime({...migration,history});
 }
 need(await authorize());
 const completed=await client.buildRun.updateMany({where:{...run,meta:{equals:meta}},data:{status:"succeeded",completedAt:new Date(),summary:"Hosted database preparation verified; runtime not admitted",meta:{...meta,binding,runtime:"not-admitted"}}});
 need(completed.count===1);
 // Provider and browser activation remain separate, explicitly unreleased.
 return publication;
}

/** Bind the host's immutable admission to the completed database preparation.
 * The existing platform journal and selected owner remain the authority. */
export async function admitPreparedHostedProductionRuntime(client:PrismaClient,input:Input,ref:TanstackPublishArtifactReference,bytes:HostedBundle,hostname:string,databaseRequired:boolean){
 const {ownerId,projectId,operationId,target}=input;
 const {pending}=hostedPreparationScope(client,input,process.env);
 need(ref.ownerId===ownerId&&ref.buildProjectId===projectId&&ref.sourceVersion===target.sourceVersion&&ref.artifactSha256===target.artifactHash&&ref.objectSha256===target.objectSha256&&SHA.test(ref.snapshotSha256));
 encodeFencedOperationHeader(input,bytes);
 const authorize=async()=>{
  if(!await pending(databaseRequired))return false;
  const project=await client.buildProject.findFirst({where:{id:projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId,currentVersion:target.sourceVersion,archivedAt:null},hostedHostname:{is:{hostname}}},select:{id:true}});
  const row=await client.buildRun.findFirst({where:{id:`hosted-db:${operationId}`,buildProjectId:projectId,operation:"migrate",provider:PROVIDER,sourceVersion:target.sourceVersion,status:"succeeded",errorCode:null,completedAt:{not:null}},select:{meta:true}});
  const m=row?.meta;
  return !!project&&!!m&&typeof m==="object"&&!Array.isArray(m)&&m.kind===PROVIDER&&m.ownerId===ownerId&&m.operationId===operationId&&m.deploymentId===target.deploymentId&&m.snapshotSha256===ref.snapshotSha256&&m.artifactHash===target.artifactHash&&m.objectSha256===target.objectSha256&&m.databaseRequired===databaseRequired&&m.runtime==="not-admitted";
 };
 need(await authorize());
 const {invokeHostedRuntimeAdmission}=await import("./privatePublishControl");
 const previous=await client.buildHostedPublicationOperation.findFirst({where:{buildProjectId:projectId,requestedByOwnerId:ownerId,supersededBy:operationId},select:{id:true}});
 if(previous){
  const proof=await readSupersessionPredecessor(client,{ownerId,projectId},previous.id,target.sourceVersion,operationId);
  need(proof&&(proof.evidence.kind==="database")===databaseRequired&&await authorize());
  await invokeHostedRuntimeAdmission(ownerId,input,bytes,hostname,ref.snapshotSha256,databaseRequired,{operation:{operationId:proof.previous.id,projectId,expectedGeneration:"0",action:"publish",target:proof.target},host:hostname,snapshotSha256:proof.evidence.snapshotSha256,databaseRequired});
 }else await invokeHostedRuntimeAdmission(ownerId,input,bytes,hostname,ref.snapshotSha256,databaseRequired);
 need(await authorize());
}

/** Explicit internal continuation of an already prepared database-free
 * publication. The original verified bundle and dependency source are required;
 * the immutable host admission must already exist for this exact operation.
 * No provider replay after an unknown outcome, no credentials and no activation. */
export async function dispatchPreparedHostedPrivateRuntime(client:PrismaClient,input:Input,ref:TanstackPublishArtifactReference,bytes:HostedBundle,dependencies:HostedDependencySource,reopenFailedClaim=false){
 const {ownerId,projectId,operationId}=input;
 const target=Object.freeze({...input.target});
 const intent=Object.freeze({...input,target});
 const {pending}=hostedPreparationScope(client,intent,process.env);
 need(ref.kind==="node-server-bundle-v1"&&ref.ownerId===ownerId&&ref.buildProjectId===projectId&&ref.sourceVersion===target.sourceVersion&&ref.artifactSha256===target.artifactHash&&ref.objectSha256===target.objectSha256&&SHA.test(ref.snapshotSha256)&&ref.objectKey===publicationKey(ownerId,projectId,target.sourceVersion,target.artifactHash,target.objectSha256)&&typeof dependencies==="function"&&process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT==="1");
 // Validate the exact immutable artifact before consuming the dispatch claim.
 encodeFencedOperationHeader(intent,bytes);
 const payload=snapshotHostedBundle(bytes);
 const preparedMeta={kind:PROVIDER,ownerId,operationId,deploymentId:target.deploymentId,snapshotSha256:ref.snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256,databaseRequired:false,history:[],binding:null,runtime:"not-admitted"};
 const prepared=async()=>await pending(false)&&!!await client.buildRun.findFirst({where:{id:`hosted-db:${operationId}`,buildProjectId:projectId,operation:"migrate",provider:PROVIDER,sourceVersion:target.sourceVersion,status:"succeeded",completedAt:{not:null},meta:{equals:preparedMeta}},select:{id:true}});
 need(await prepared());
 const meta={kind:RUNTIME_PROVIDER,ownerId,operationId,deploymentId:target.deploymentId,snapshotSha256:ref.snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256};
 const run={id:`hosted-runtime:${operationId}`,buildProjectId:projectId,operation:"deploy" as const,provider:RUNTIME_PROVIDER,sourceVersion:target.sourceVersion,status:"running" as const,errorCode:null,completedAt:null};
 await claimHostedRuntimeRun(client,{id:run.id,buildProjectId:projectId,operation:"deploy",provider:RUNTIME_PROVIDER,sourceVersion:target.sourceVersion,meta,summary:"Prepare private hosted runtime",failedErrorCode:"HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED"},reopenFailedClaim,"duplicate runtime claim");
 let revoked=false;
 const authorize=async()=>!revoked&&await prepared()&&!!await client.buildRun.findFirst({where:{...run,meta:{equals:meta}},select:{id:true}})&&!revoked;
 try{
  need(await authorize());
  // Recheck ownership and operation again immediately before dependency export.
  const receipt=await invokeHostedPrivateRuntime(ownerId,intent,payload,async signal=>{need(await authorize());return dependencies(signal);});
  need(await authorize());
  const saved=await client.buildRun.updateMany({where:{...run,meta:{equals:meta}},data:{status:"succeeded",completedAt:new Date(),summary:"Private hosted runtime verified; public routing not admitted",meta:{...meta,receipt:{...receipt}}}});
  need(saved.count===1);
  return receipt;
 }catch{
  // An uncertain remote result is not permission to repeat dispatch. Retain
  // the unique claim, revoke callbacks, and record a bounded failure only if
  // this exact running claim still exists (never overwrite a saved receipt).
  revoked=true;
  try{await client.buildRun.updateMany({where:{...run,meta:{equals:meta}},data:{status:"failed",errorCode:"HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED",completedAt:new Date(),summary:"Hosted static runtime requires reconciliation"}});}catch{/* The original durable claim still blocks redispatch. */}
  throw Error("HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED");
 }
}


export type HostedDatabaseRuntimeReceipt=Readonly<{state:"private-runtime-ready";projectId:string;operationId:string;objectSha256:string;publicRouting:false;databaseAdmitted:true}>;
/** Trusted internal handoff contract. The isolated host adapter must consume
 * the secret privately, enforce the exact database/role relay, and revoke the
 * relay on failed authorization. Never serialize this object into a BuildRun,
 * browser response, command arguments, model context or application source. */
export type HostedDatabaseRuntimeDispatch=(input:Readonly<{
 credential:DevelopmentDatabaseCredential;transport:StandaloneDatabaseTransport;bytes:HostedBundle;
 authorize:()=>Promise<boolean>;
}>)=>Promise<HostedDatabaseRuntimeReceipt>;

/** First-publication runtime admission. The adapter is trusted server code,
 * not an HTTP request or user-selected function. This is not public activation.
 * A consumed claim stays pending after an ambiguous error; do not reopen or
 * resend a secret blindly. The host adapter and renewable authorization poll
 * must be connected before calling this from the public publishing path. */
export async function dispatchPreparedHostedDatabaseRuntime(client:PrismaClient,input:Input,ref:TanstackPublishArtifactReference,bytes:HostedBundle,dispatch:HostedDatabaseRuntimeDispatch,env:Readonly<Record<string,string|undefined>>=process.env,reopenFailedClaim=false):Promise<HostedDatabaseRuntimeReceipt>{
 const {ownerId,projectId,operationId}=input;
 const target=Object.freeze({...input.target});
 const intent=Object.freeze({...input,target});
 const {pending}=hostedPreparationScope(client,intent,env);
 need(env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT==="1"&&typeof dispatch==="function"&&ref.kind==="node-server-bundle-v1"&&ref.ownerId===ownerId&&ref.buildProjectId===projectId&&ref.sourceVersion===target.sourceVersion&&ref.artifactSha256===target.artifactHash&&ref.objectSha256===target.objectSha256&&SHA.test(ref.snapshotSha256)&&ref.objectKey===publicationKey(ownerId,projectId,target.sourceVersion,target.artifactHash,target.objectSha256));
 encodeFencedOperationHeader(intent,bytes);
 const payload=snapshotHostedBundle(bytes);
 need(await pending(true));
 const transport=configuredStandaloneDatabaseTransport(env);need(transport);
 const admin=configuredStandaloneDatabaseAdmin(env);
 await verifyStandaloneDatabaseAdmission(client,admin);
 const scope:ProductionDatabaseScope={ownerId,projectId,sourceVersion:target.sourceVersion,environment:"production"};
 const saved=await projectReader(client,ownerId,projectId).getOwnedBuildProject(ownerId,projectId);
 need(saved?.specification&&saved.buildProjectId===projectId&&saved.sourceVersion===scope.sourceVersion&&saved.status!=="archived"&&saved.stackId==="tanstack-start-v1");
 const request=createRegisteredProductionBuildJob({workspace:saved.workspace,buildProjectId:projectId,specification:saved.specification,sourceVersion:scope.sourceVersion},{detachedTransport:true});
 need(createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]})).digest("hex")===ref.snapshotSha256);
 const history=expectedStandaloneDevelopmentHistory(request.files).map(m=>({name:m.name,checksum:m.checksum}));
 need(history.length>0);
 const preparation={id:`hosted-db:${operationId}`,buildProjectId:projectId,operation:"migrate" as const,provider:PROVIDER,sourceVersion:scope.sourceVersion,status:"succeeded" as const,completedAt:{not:null}};
 const row=await client.buildRun.findFirst({where:preparation,select:{meta:true}});
 const m=row?.meta;
 need(m&&typeof m==="object"&&!Array.isArray(m)&&m.binding&&typeof m.binding==="object"&&!Array.isArray(m.binding)&&typeof m.binding.resourceId==="string");
 const binding=await readPublicationBinding(client,scope,admin.fence,m.binding.resourceId,input,ref);
 const preparedMeta={kind:PROVIDER,ownerId,operationId,deploymentId:target.deploymentId,snapshotSha256:ref.snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256,databaseRequired:true,history,binding,runtime:"not-admitted"};
 const prepared=async()=>await pending(true)&&!!await client.buildRun.findFirst({where:{...preparation,meta:{equals:preparedMeta}},select:{id:true}});
 need(await prepared());
 const meta={kind:RUNTIME_PROVIDER,ownerId,operationId,deploymentId:target.deploymentId,snapshotSha256:ref.snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256,databaseRequired:true,binding};
 const run={id:`hosted-runtime:${operationId}`,buildProjectId:projectId,operation:"deploy" as const,provider:RUNTIME_PROVIDER,sourceVersion:scope.sourceVersion,status:"running" as const,errorCode:null,completedAt:null};
 const receipt:HostedDatabaseRuntimeReceipt={state:"private-runtime-ready",projectId,operationId,objectSha256:target.objectSha256,publicRouting:false,databaseAdmitted:true};
 // A single durable claim precedes any vault access or runtime LOGIN.
 await claimHostedRuntimeRun(client,{id:run.id,buildProjectId:projectId,operation:"deploy",provider:RUNTIME_PROVIDER,sourceVersion:scope.sourceVersion,meta,summary:"Prepare database-connected private hosted runtime",failedErrorCode:"HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED"},reopenFailedClaim,"duplicate database runtime claim");
 let revoked=false;
 const authorize=async()=>{
  if(revoked||!await prepared())return false;
  const current=await readPublicationBinding(client,scope,admin.fence,binding.resourceId,input,ref);
  if(current.allocationId!==binding.allocationId||current.database!==binding.database||current.clusterSystemId!==binding.clusterSystemId||current.resourceId!==binding.resourceId)return false;
  // Permit the same private candidate after its readiness receipt is saved,
  // while its exact publication is still pending. Public active deployments
  // require the separate committed-generation authority, not this claim.
  return !!await client.buildRun.findFirst({where:{...run,meta:{equals:meta}},select:{id:true}})||!!await client.buildRun.findFirst({where:{...run,status:"succeeded",completedAt:{not:null},meta:{equals:{...meta,receipt:{...receipt}}}},select:{id:true}});
 };
 try{
 const resolver=createStandaloneDatabaseCredentialResolver(databaseAuthority(client));
 await resolver.withProductionRuntimeCredential({scope,fence:admin.fence,resourceId:binding.resourceId,allocationId:binding.allocationId,authorize:async(candidate,purpose)=>purpose==="runtime"&&candidate.ownerId===scope.ownerId&&candidate.projectId===scope.projectId&&candidate.sourceVersion===scope.sourceVersion&&"environment" in candidate&&candidate.environment==="production"&&await authorize()},async credential=>{
  need(credential.purpose==="runtime"&&credential.resourceId===binding.resourceId&&credential.allocationId===binding.allocationId&&credential.clusterSystemId===binding.clusterSystemId&&credential.database===binding.database&&credential.username===binding.database+"_r"&&/^[a-f0-9]{64}$/.test(credential.password)&&await authorize());
  const runtimeProof={scope,admin,database:binding.database,allocationId:binding.allocationId,fenceBinding:initialProductionRuntimeFenceBinding(projectId,binding.allocationId),history,authorize};
  if(input.expectedGeneration===0n)await reopenProductionMigrationRuntime(runtimeProof);
  else await verifyOpenProductionMigrationRuntime(runtimeProof);
  need(await authorize());
  const actual=await dispatch({credential,transport:Object.freeze({...transport}),bytes:payload,authorize});
  need(actual&&Object.keys(actual).length===Object.keys(receipt).length&&Object.entries(receipt).every(([key,value])=>actual[key as keyof HostedDatabaseRuntimeReceipt]===value));
  need(await authorize());
 });
 const result=await client.buildRun.updateMany({where:{...run,meta:{equals:meta}},data:{status:"succeeded",completedAt:new Date(),summary:"Private hosted database runtime verified; public routing not admitted",meta:{...meta,receipt:{...receipt}}}});
 need(result.count===1&&await authorize());
 return receipt;
 }catch{
  // No secret in failures. Do not repeat LOGIN, DDL or dispatch. The durable
  // publication remains pending for exact reconciliation. Revoke the live
  // callback immediately, even when the platform is temporarily unavailable.
  revoked=true;
  try{await client.buildRun.updateMany({where:{...run,meta:{equals:meta}},data:{status:"failed",errorCode:"HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED",completedAt:new Date(),summary:"Hosted database runtime requires reconciliation"}});}catch{/* Pending journal still blocks public activation. */}
  throw Error("HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
 }
}

/** Connect the exact existing runtime claim to the production SSH adapter.
 * Durable grant renewal belongs to the independent worker, not this request.
 * The host waits for the independent grant writer, not a request-owned lease. */
export async function dispatchOwnedHostedDatabasePrivateRuntime(client:PrismaClient,input:Input,ref:TanstackPublishArtifactReference,bytes:HostedBundle,dependencies:HostedDependencySource,reopenFailedClaim=false){
 const {projectHostedProductionRuntimeGrant}=await import("../renewal/hostedProductionRuntimeGrant");
 const {invokeHostedDatabasePrivateRuntime}=await import("./privatePublishControl");
 return dispatchPreparedHostedDatabaseRuntime(client,input,ref,bytes,async dispatch=>{
  const grant=await projectHostedProductionRuntimeGrant(client,{projectId:input.projectId,ownerId:input.ownerId,operationId:input.operationId});
  need(grant&&grant.phase==="pending"&&grant.projectId===input.projectId&&grant.operationId===input.operationId&&grant.objectSha256===input.target.objectSha256&&grant.resourceId===dispatch.credential.resourceId&&grant.allocationId===dispatch.credential.allocationId&&grant.database===dispatch.credential.database&&await dispatch.authorize());
  return invokeHostedDatabasePrivateRuntime(input.ownerId,input,dispatch,dependencies);
 },process.env,reopenFailedClaim);
}

/** Continue the same publication, not a second command or a new migration.
 * Verify the exact durable private-runtime receipt before provider commit.
 * The existing journal CAS records the provider acknowledgement; no public
 * URL or route permission is inferred from this internal commit. */
export async function commitPreparedHostedProductionRuntime(client:PrismaClient,input:Input,ref:TanstackPublishArtifactReference,bytes:HostedBundle){
 const {ownerId,projectId,operationId,target}=input;
 const {pending}=hostedPreparationScope(client,input,process.env);
 need(ref.ownerId===ownerId&&ref.buildProjectId===projectId&&ref.sourceVersion===target.sourceVersion&&ref.artifactSha256===target.artifactHash&&ref.objectSha256===target.objectSha256&&SHA.test(ref.snapshotSha256));
 encodeFencedOperationHeader(input,bytes);
 const row=await client.buildRun.findFirst({where:{id:`hosted-runtime:${operationId}`,buildProjectId:projectId,operation:"deploy",provider:RUNTIME_PROVIDER,sourceVersion:target.sourceVersion,status:"succeeded",errorCode:null,completedAt:{not:null}},select:{meta:true}});
 const m=row?.meta;need(m&&typeof m==="object"&&!Array.isArray(m));
 const db=m.databaseRequired===true;
 if(db)need(m.binding&&typeof m.binding==="object"&&!Array.isArray(m.binding));
 const base={kind:RUNTIME_PROVIDER,ownerId,operationId,deploymentId:target.deploymentId,snapshotSha256:ref.snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256};
 const receipt={state:"private-runtime-ready",projectId,operationId,objectSha256:target.objectSha256,publicRouting:false,databaseAdmitted:db};
 const ready={...base,...(db?{databaseRequired:true,binding:m.binding!}:{}),receipt};
 const authorize=async()=>await pending(db)&&!!await client.buildRun.findFirst({where:{id:`hosted-runtime:${operationId}`,buildProjectId:projectId,provider:RUNTIME_PROVIDER,operation:"deploy",sourceVersion:target.sourceVersion,status:"succeeded",errorCode:null,completedAt:{not:null},meta:{equals:ready}},select:{id:true}});
 // Json filter equality also rejects any metadata/receipt fields not in the
 // canonical claim. DB-specific binding has independently been validated in
 // the grant projection and host before launch; require a fresh grant here.
 need(await authorize());
 if(db){const {projectHostedProductionRuntimeGrant}=await import("../renewal/hostedProductionRuntimeGrant");const grant=await projectHostedProductionRuntimeGrant(client,{projectId,ownerId,operationId});need(grant?.phase==="pending"&&grant.operationId===operationId&&grant.objectSha256===target.objectSha256);}
 const {invokeHostedRuntimeCommit}=await import("./privatePublishControl");
 const {parseFencedAcknowledgement}=await import("../publication/hostedFencedProtocol");
 const acknowledgement=parseFencedAcknowledgement(JSON.parse(await invokeHostedRuntimeCommit(ownerId,input,bytes)),projectId);
 need(await authorize());
 const result=await completeHostedPublication(client,{ownerId,projectId,operationId,acknowledgement});
 need(result.state==="completed");return result;
}
