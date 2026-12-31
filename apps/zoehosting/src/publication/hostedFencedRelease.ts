import {currentTask} from "../authority/admission";
import {publicationKey} from "@zoeskoul/storage-core/keys";
import "server-only";
import {observeHostedRuntimeSubstage} from "./hostedPublicationFailureEvidence";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PrismaClient } from "@zoeskoul/db";
import type { TanstackPublishArtifactReference } from "../../../zoebuild/src/lib/build/tanstackPublishArtifact";
import type { PendingHostedPublication } from "@zoeskoul/hosting-core/hostedPublicationRecovery";
import { HOSTED_RUNTIME_KIND, HOSTED_RUNTIME_PROVIDER } from "@zoeskoul/hosting-core/hostedActivationEvidence";
import { executeOwnedFencedPublication, recoverOwnedFencedPublication } from "./hostedFencedPublication";
import { invokeHostedFencedCommand, type HostedDependencySource } from "../runtime/privatePublishControl";
import { parseFencedStatus } from "./hostedFencedProtocol";
import { isValidReservation } from "../domains/hostedHostname";
import { productionHostedSelection, productionHostedScope } from "../authority/hostedProductionPolicy";

import {matchesHostedBundle,readVerifiedHostedBundle,type HostedBundle,type HostedBundleStore} from "./verifiedHostedBundle";

type Scope = Readonly<{ownerId:string;projectId:string;hostname:string}>;
type Store = HostedBundleStore;
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const HEX=/^[a-f0-9]{64}$/;
const hash=(b:string|Uint8Array)=>createHash("sha256").update(b).digest("hex");
function need(v:unknown,code:string):asserts v {if(!v)throw new Error(code);}
export function selectsFencedRelease(projectId:string,env:Readonly<Record<string,string|undefined>>):boolean {
  return !!productionHostedSelection(projectId,env);
}
function scopeWhere(s:Scope){
  need(ID.test(s.ownerId)&&ID.test(s.projectId)&&isValidReservation(s.hostname),"FENCED_SCOPE_INVALID");
  const selected=productionHostedScope(s.projectId,s.ownerId,process.env);
  need(selectsFencedRelease(s.projectId,process.env)&&selected?.ownerId===s.ownerId,"FENCED_RELEASE_DISABLED");
  return {id:s.projectId,status:{not:"archived" as const},stackId:"tanstack-start-v1",codeProject:{ownerId:s.ownerId,archivedAt:null},hostedHostname:{is:{hostname:s.hostname}}};
}
export function fencedBundleKey(ownerId:string,projectId:string,target:{sourceVersion:number;artifactHash:string;objectSha256:string}){
  need(ID.test(ownerId)&&ID.test(projectId)&&Number.isSafeInteger(target.sourceVersion)&&target.sourceVersion>0&&target.sourceVersion<=2147483647&&HEX.test(target.artifactHash)&&HEX.test(target.objectSha256),"FENCED_BUNDLE_IDENTITY_INVALID");
  return publicationKey(ownerId,projectId,target.sourceVersion,target.artifactHash,target.objectSha256);
}
export function verifyFencedCandidate(s:Scope,ref:TanstackPublishArtifactReference,bytes:HostedBundle){
  const target={sourceVersion:ref.sourceVersion,artifactHash:ref.artifactSha256,objectSha256:ref.objectSha256};
  need(ref.kind==="node-server-bundle-v1"&&ref.ownerId===s.ownerId&&ref.buildProjectId===s.projectId&&HEX.test(ref.snapshotSha256)&&ref.objectKey===fencedBundleKey(s.ownerId,s.projectId,target)&&matchesHostedBundle(bytes,ref.objectSha256)&&Number.isSafeInteger(ref.artifactFiles)&&ref.artifactFiles>0&&ref.artifactFiles<=2147483647&&Number.isSafeInteger(ref.artifactBytes)&&ref.artifactBytes>0&&ref.artifactBytes<=2147483647,"FENCED_ARTIFACT_INVALID");
  return {deploymentId:`hosted-${hash(JSON.stringify([s.projectId,ref.sourceVersion,ref.artifactSha256,ref.objectSha256]))}`,...target};
}
type Journal = {id:string;buildProjectId:string;requestedByOwnerId:string;expectedGeneration:bigint;action:string;targetDeploymentId:string|null;targetSourceVersion:number|null;targetArtifactHash:string|null;targetObjectSha256:string|null};
export function pendingIntent(s:Scope,r:Journal):PendingHostedPublication & {ownerId:string}{
  need(r.buildProjectId===s.projectId&&r.requestedByOwnerId===s.ownerId&&ID.test(r.id)&&r.expectedGeneration>=0n,"FENCED_PENDING_SCOPE_INVALID");
  const base={ownerId:s.ownerId,projectId:s.projectId,operationId:r.id,expectedGeneration:r.expectedGeneration};
  if(r.action==="unpublish"){
    need(r.targetDeploymentId===null&&r.targetSourceVersion===null&&r.targetArtifactHash===null&&r.targetObjectSha256===null,"FENCED_PENDING_TARGET_INVALID");
    return {...base,action:"unpublish",target:null};
  }
  need((r.action==="publish"||r.action==="rollback")&&r.targetDeploymentId&&ID.test(r.targetDeploymentId)&&r.targetSourceVersion!==null&&r.targetArtifactHash&&r.targetObjectSha256,"FENCED_PENDING_TARGET_INVALID");
  const target={deploymentId:r.targetDeploymentId,sourceVersion:r.targetSourceVersion,artifactHash:r.targetArtifactHash,objectSha256:r.targetObjectSha256};
  fencedBundleKey(s.ownerId,s.projectId,target);
  return {...base,action:r.action,target};
}
/** Owner-scoped recovery only. A second Publish click reads the durable acknowledgement;
 * redispatch requires an explicit exact operation id and uses only the original bundle. */
export async function inspectFencedRelease(client:PrismaClient,s:Scope,retryId:string|null,store:()=>Store){
  const filter=scopeWhere(s);
  const state=await client.$transaction(async tx=>{
    const p=await tx.buildProject.findFirst({where:filter,select:{hostedActivation:{select:{generation:true}}}});
    need(p,"FENCED_PROJECT_DENIED");
    const pending=await tx.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,completedAt:null,supersededBy:null}});
    return {generation:p.hostedActivation?.generation??0n,pending};
  },{isolationLevel:"RepeatableRead"});
  if(state.pending){
    const input=pendingIntent(s,state.pending);
    need(retryId===null||retryId===input.operationId,"FENCED_RETRY_MISMATCH");
    const recovered=await recoverOwnedFencedPublication(client,input);
    if(recovered.state==="completed")return {state:"completed" as const,record:recovered};
    if(retryId===null)return {state:"pending" as const,operationId:input.operationId};
    // An uncertain remote mutation is reconciled by status only. It is never
    // redispatched from a browser retry, even when the retained bundle exists.
    return {state:"pending" as const,operationId:input.operationId};
  }
  need(retryId===null,"FENCED_RETRY_NOT_FOUND");
  const runtime=parseFencedStatus(await invokeHostedFencedCommand(s.ownerId,s.projectId,"fenced-ack"),s.projectId);
  need(runtime.fence===state.generation,"FENCED_RUNTIME_GENERATION_MISMATCH");
  return {state:"new" as const,generation:state.generation};
}
/** A ready target is verified build material, not proof of active serving.
 * Never modify an existing artifact/deployment to force identity equality. */
function assertStandaloneHostingActivationReady():void { throw new Error("BUILD_STANDALONE_HOSTING_NOT_READY"); }
export async function publishFencedRelease(client:PrismaClient,s:Scope,generation:bigint,ref:TanstackPublishArtifactReference,bytes:HostedBundle,dependencies?:HostedDependencySource,operationId=randomUUID() as string,supersedes?:string){
  need(ID.test(operationId),"FENCED_OPERATION_ID_INVALID");
  const production=productionHostedSelection(s.projectId,process.env);
  if(!production)assertStandaloneHostingActivationReady();
  need(generation>=0n,"FENCED_PRODUCTION_GENERATION_INVALID");
  const filter=scopeWhere(s),target=verifyFencedCandidate(s,ref,bytes);
  await client.$transaction(async tx=>{
    const p=await tx.buildProject.findFirst({where:{...filter,codeProject:{...filter.codeProject,currentVersion:ref.sourceVersion}},select:{hostedActivation:{select:{generation:true}}}});
    need(p&&(p.hostedActivation?.generation??0n)===generation,"FENCED_SOURCE_OR_GENERATION_CHANGED");
    const pending=await tx.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,completedAt:null,supersededBy:null},select:{id:true}});
    need(supersedes?generation===0n&&pending?.id===supersedes:!pending,"FENCED_OPERATION_PENDING");
    const data={buildProjectId:s.projectId,sourceVersion:ref.sourceVersion,artifactHash:ref.artifactSha256,kind:ref.kind,provider:HOSTED_RUNTIME_PROVIDER,outputPath:ref.objectKey,fileCount:ref.artifactFiles,totalBytes:ref.artifactBytes};
    // The compiled hash may be identical while the attested runtime dependency
    // bundle differs. Select the complete immutable object identity; never
    // repoint an existing artifact or deployment to a different bundle.
    const existing=await tx.buildArtifact.findUnique({where:{buildProjectId_sourceVersion_artifactHash_outputPath:{buildProjectId:data.buildProjectId,sourceVersion:data.sourceVersion,artifactHash:data.artifactHash,outputPath:data.outputPath}}});
    const a=existing??await tx.buildArtifact.create({data});
    need(a.kind===data.kind&&a.provider===data.provider&&a.outputPath===data.outputPath&&a.fileCount===data.fileCount&&a.totalBytes===data.totalBytes,"FENCED_ARTIFACT_RECORD_CONFLICT");
    const d={id:target.deploymentId,buildProjectId:s.projectId,buildArtifactId:a.id,sourceVersion:target.sourceVersion,environment:"production",kind:HOSTED_RUNTIME_KIND,provider:HOSTED_RUNTIME_PROVIDER,providerRef:target.objectSha256,status:"ready" as const,hostname:s.hostname,artifactHash:target.artifactHash};
    const saved=await tx.buildDeployment.findUnique({where:{id:d.id}})??await tx.buildDeployment.create({data:d});
    need(saved.buildProjectId===d.buildProjectId&&saved.buildArtifactId===d.buildArtifactId&&saved.sourceVersion===d.sourceVersion&&saved.environment===d.environment&&saved.kind===d.kind&&saved.provider===d.provider&&saved.providerRef===d.providerRef&&saved.status===d.status&&saved.hostname===d.hostname&&saved.artifactHash===d.artifactHash,"FENCED_DEPLOYMENT_RECORD_CONFLICT");
  },{isolationLevel:"Serializable"});
  const input={...s,operationId,expectedGeneration:generation,action:"publish" as const,target};
  // Production preparation is a stage of this same publication, not a second
  // operation. Keep activation fenced until the hosted runtime consumer exists.
  if(production){
    const {prepareOwnedHostedProductionDatabase,admitPreparedHostedProductionRuntime,dispatchPreparedHostedPrivateRuntime,dispatchOwnedHostedDatabasePrivateRuntime,commitPreparedHostedProductionRuntime}=await import("../runtime/hostedProductionDatabasePreparation");
    const publication=await observeHostedRuntimeSubstage(s.projectId,operationId,"database-preparation",()=>supersedes?prepareOwnedHostedProductionDatabase(client,input,ref,process.env,supersedes):prepareOwnedHostedProductionDatabase(client,input,ref));
    // A real backend caller with the original attested dependency stream may
    // continue through private runtime preparation and the provider fence.
    // Browser activation and public serving remain separately gated.
    if(!dependencies)return publication;
    const row=await client.buildRun.findFirst({where:{id:`hosted-db:${input.operationId}`,buildProjectId:s.projectId,status:"succeeded",completedAt:{not:null}},select:{meta:true}});
    const m=row?.meta;need(m&&typeof m==="object"&&!Array.isArray(m)&&typeof m.databaseRequired==="boolean","FENCED_DATABASE_PREPARATION_MISSING");
    const databaseRequired=m.databaseRequired;
    await observeHostedRuntimeSubstage(s.projectId,operationId,"admission",()=>admitPreparedHostedProductionRuntime(client,input,ref,bytes,s.hostname,databaseRequired));
    await observeHostedRuntimeSubstage(s.projectId,operationId,"runtime-preparation",async()=>{
      if(databaseRequired)await dispatchOwnedHostedDatabasePrivateRuntime(client,input,ref,bytes,dependencies);
      else await dispatchPreparedHostedPrivateRuntime(client,input,ref,bytes,dependencies);
    });
    return observeHostedRuntimeSubstage(s.projectId,operationId,"commit",()=>commitPreparedHostedProductionRuntime(client,input,ref,bytes));
  }
  // Existing executor persists the intent before invoking the provider.
  return executeOwnedFencedPublication(client,input);
}

type RuntimeClaimRow=Readonly<{
  id:string;buildProjectId:string;operation:string;provider:string;sourceVersion:number|null;
  status:string;errorCode:string|null;completedAt:Date|null;meta:unknown;
}>;
type EvidenceKind="static"|"database";
const PRIVATE_RUNTIME_PROVIDER="zoebuild-hosted-private-runtime-v1";
const PRIVATE_RUNTIME_FAILURE={
  static:"HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED",
  database:"HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED",
} as const;

function readRuntimeClaim(client:PrismaClient,operationId:string){
  return client.buildRun.findUnique({where:{id:`hosted-runtime:${operationId}`},select:{id:true,buildProjectId:true,operation:true,provider:true,sourceVersion:true,status:true,errorCode:true,completedAt:true,meta:true}}) as Promise<RuntimeClaimRow|null>;
}

/** Only an exact terminal failed private-runtime claim matching this
 * publication target, evidence kind and metadata may be resumed. */
function runtimeFailureKind(row:RuntimeClaimRow,s:{ownerId:string;projectId:string},input:PendingHostedPublication&{ownerId:string},snapshotSha256:string):EvidenceKind|null {
  const target=input.target;
  if(input.action!=="publish"||!target||row.id!==`hosted-runtime:${input.operationId}`||row.buildProjectId!==s.projectId||
     row.operation!=="deploy"||row.provider!==PRIVATE_RUNTIME_PROVIDER||row.sourceVersion!==target.sourceVersion||
     row.status!=="failed"||!(row.completedAt instanceof Date)||!Number.isFinite(row.completedAt.getTime()))return null;
  const base={kind:PRIVATE_RUNTIME_PROVIDER,ownerId:s.ownerId,operationId:input.operationId,deploymentId:target.deploymentId,
    snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256};
  if(row.errorCode===PRIVATE_RUNTIME_FAILURE.static&&isDeepStrictEqual(row.meta,base))return "static";
  if(row.errorCode===PRIVATE_RUNTIME_FAILURE.database){
    const meta=row.meta as Record<string,unknown>|null;
    return meta&&typeof meta==="object"&&!Array.isArray(meta)&&meta.databaseRequired===true&&meta.binding&&
      typeof meta.binding==="object"&&!Array.isArray(meta.binding)&&isDeepStrictEqual(meta,{...base,databaseRequired:true,binding:meta.binding})?"database":null;
  }
  return null;
}

function sameRuntimeClaim(a:RuntimeClaimRow|null,b:RuntimeClaimRow|null){
  return !!a&&!!b&&a.id===b.id&&a.buildProjectId===b.buildProjectId&&a.operation===b.operation&&a.provider===b.provider&&
    a.sourceVersion===b.sourceVersion&&a.status===b.status&&a.errorCode===b.errorCode&&
    (a.completedAt instanceof Date)&&(b.completedAt instanceof Date)&&a.completedAt.getTime()===b.completedAt.getTime()&&
    isDeepStrictEqual(a.meta,b.meta);
}

/** Recover the exact failed publication. A missing runtime claim may obtain a
 * fresh attestation for exactly the retained bundle. An exact terminal failed
 * private-runtime claim may be resumed only under a bounded, cooldown-gated
 * hosted-resume claim with CAS; unknown, running or succeeded claims never
 * replay a provider mutation. */
export async function recoverFailedFencedRelease(client:PrismaClient,s:{ownerId:string;projectId:string},expected:{operationId:string;sourceVersion:number;expectedGeneration:bigint;snapshotSha256:string},store:()=>Store,renewDependencies?:(ref:TanstackPublishArtifactReference,retained?:HostedBundle)=>Promise<HostedDependencySource>,mode:"failed-continuation"|"acknowledgement-only"="failed-continuation"){
  const p=await client.buildProject.findFirst({where:{id:s.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:s.ownerId,archivedAt:null}},select:{hostedHostname:{select:{hostname:true}}}});
  if(!p?.hostedHostname)return false;
  const scope={...s,hostname:p.hostedHostname.hostname};scopeWhere(scope);
  const row=await client.buildHostedPublicationOperation.findFirst({where:{id:expected.operationId,buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:expected.expectedGeneration,targetSourceVersion:expected.sourceVersion,completedAt:null,supersededBy:null,activationToken:null}});
  if(!row)return false;
  const input=pendingIntent(scope,row);
  need(input.action==="publish"&&input.operationId===expected.operationId&&input.expectedGeneration===expected.expectedGeneration&&input.target.sourceVersion===expected.sourceVersion,"FENCED_RECOVERY_SCOPE_MISMATCH");
  const recovered=await recoverOwnedFencedPublication(client,input);
  if(recovered.state==="completed")return true;
  if(recovered.state!=="await-provider"||mode==="acknowledgement-only")return false;
  const {checkV1Feature}=await import("../../../zoebuild/src/lib/billing/v1FeatureAccess");
  if(await checkV1Feature(s.ownerId,"publish"))return false;
  const {readHostedPreparationEvidence}=await import("./hostedRetainedReleaseAdmission");
  const ready=await readHostedPreparationEvidence(client,s,input.target,input.operationId);
  let evidence=ready;
  let failedRuntime:RuntimeClaimRow|null=null;
  let runtimeKind:EvidenceKind|null=null;
  if(!evidence&&renewDependencies&&(currentTask()||process.env.ZOEHOSTING_PROCESS==="worker"||process.env.ZOEBUILD_GENERATION_WORKER_PROCESS==="1")&&process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT==="1"){
    // A missing success receipt alone is NOT proof of absence of dispatch.
    // Inspect any existing claim before reading secondary evidence so a
    // foreign/running/malformed claim fails closed without extra work.
    const runtime=await readRuntimeClaim(client,input.operationId);
    if(runtime){
      runtimeKind=runtimeFailureKind(runtime,s,input,expected.snapshotSha256);
      if(!runtimeKind)return false;
      failedRuntime=runtime;
    }
    const {readHostedDatabasePreparationEvidence}=await import("./hostedRetainedReleaseAdmission");
    const databaseEvidence=await readHostedDatabasePreparationEvidence(client,s,input.target,input.operationId);
    if(!databaseEvidence||(runtimeKind&&databaseEvidence.kind!==runtimeKind))return false;
    if(runtimeKind==="database"){
      const meta=failedRuntime!.meta as {binding?:unknown};
      if(!databaseEvidence||databaseEvidence.kind!=="database"||!isDeepStrictEqual(meta.binding,databaseEvidence.binding))return false;
    }
    evidence=databaseEvidence;
  }
  if(!evidence||evidence.snapshotSha256!==expected.snapshotSha256||(evidence.kind!=="static"&&evidence.kind!=="database"))return false;
  const t=input.target;
  const key=fencedBundleKey(s.ownerId,s.projectId,t);
  const d=await client.buildDeployment.findFirst({where:{id:t.deploymentId,buildProjectId:s.projectId,sourceVersion:t.sourceVersion,artifactHash:t.artifactHash,providerRef:t.objectSha256,hostname:scope.hostname,environment:"production",kind:HOSTED_RUNTIME_KIND,provider:HOSTED_RUNTIME_PROVIDER,status:"ready"},select:{buildArtifact:{select:{kind:true,provider:true,buildProjectId:true,sourceVersion:true,artifactHash:true,outputPath:true,fileCount:true,totalBytes:true}}}});
  const a=d?.buildArtifact;
  if(!a||a.kind!=="node-server-bundle-v1"||a.provider!==HOSTED_RUNTIME_PROVIDER||a.buildProjectId!==s.projectId||a.sourceVersion!==t.sourceVersion||a.artifactHash!==t.artifactHash||a.outputPath!==key)return false;
  const ref:TanstackPublishArtifactReference={kind:"node-server-bundle-v1",ownerId:s.ownerId,buildProjectId:s.projectId,sourceVersion:t.sourceVersion,snapshotSha256:evidence.snapshotSha256,artifactSha256:t.artifactHash,objectSha256:t.objectSha256,objectKey:key,artifactFiles:a.fileCount,artifactBytes:a.totalBytes};
  const bytes=await readVerifiedHostedBundle(store(),key,ref.objectSha256).catch((error:unknown)=>{
    if(error instanceof Error&&error.message==="HOSTED_BUNDLE_INTEGRITY_INVALID")throw Error("FENCED_ARTIFACT_INVALID");
    throw error;
  });if(!bytes)return false;
  need(verifyFencedCandidate(scope,ref,bytes).deploymentId===t.deploymentId,"FENCED_RECOVERY_ARTIFACT_MISMATCH");
  // Reuse the production commit authority. It rechecks saved revision,
  // plan, database identity, pending journal, runtime receipt and fresh grant.
  const {commitPreparedHostedProductionRuntime,admitPreparedHostedProductionRuntime,dispatchPreparedHostedPrivateRuntime,dispatchOwnedHostedDatabasePrivateRuntime}=await import("../runtime/hostedProductionDatabasePreparation");
  if(!ready){
    if(!renewDependencies)return false;
    if(evidence.kind==="database"&&await checkV1Feature(s.ownerId,"database"))return false;
    if(failedRuntime){
      const current=await readRuntimeClaim(client,input.operationId);
      if(!current||runtimeFailureKind(current,s,input,evidence.snapshotSha256)!==runtimeKind||!sameRuntimeClaim(current,failedRuntime))return false;
    }else if(await client.buildRun.findUnique({where:{id:`hosted-runtime:${input.operationId}`},select:{id:true}}))return false;
    // Admission is idempotent for the exact immutable intent. The bounded
    // hosted-resume claim serializes one retry and permits reopening only the
    // exact terminal failed runtime claim for this operation.
    const claim={id:`hosted-resume:${input.operationId}`,buildProjectId:s.projectId,operation:"deploy" as const,provider:"zoebuild-hosted-publication-resume-v1",sourceVersion:t.sourceVersion};
    const identity={ownerId:s.ownerId,operationId:input.operationId,objectSha256:t.objectSha256};
    const prior=await client.buildRun.findUnique({where:{id:claim.id},select:{buildProjectId:true,operation:true,provider:true,sourceVersion:true,status:true,completedAt:true,errorCode:true,meta:true}});
    let attempt=1;
    if(prior){
      if(prior.buildProjectId!==claim.buildProjectId||prior.operation!==claim.operation||prior.provider!==claim.provider||prior.sourceVersion!==claim.sourceVersion||prior.status!=="failed"||prior.errorCode!=="HOSTED_RESUME_REVIEW_REQUIRED"||!prior.completedAt)return false;
      const m=prior.meta;
      if(!m||typeof m!=="object"||Array.isArray(m)||m.ownerId!==identity.ownerId||m.operationId!==identity.operationId||m.objectSha256!==identity.objectSha256||Object.keys(m).some(k=>!["ownerId","operationId","objectSha256","attempt"].includes(k)))return false;
      // Existing failed receipts from before retry support count as attempt 1.
      const previous=m.attempt===undefined?1:m.attempt;
      if(typeof previous!=="number"||!Number.isSafeInteger(previous)||previous<1||previous>=3)return false;
      if(Date.now()-prior.completedAt.getTime()<(previous===1?30_000:120_000))return false;
      attempt=previous+1;
      const priorMeta={...identity,...(m.attempt===undefined?{}:{attempt:previous})};
      const claimed=await client.buildRun.updateMany({where:{...claim,status:"failed",completedAt:prior.completedAt,errorCode:"HOSTED_RESUME_REVIEW_REQUIRED",meta:{equals:priorMeta}},data:{status:"running",startedAt:new Date(),completedAt:null,errorCode:null,meta:{...identity,attempt},summary:"Renew exact hosted dependency evidence"}});
      if(claimed.count!==1)return false;
    }else{
      try{await client.buildRun.create({data:{...claim,status:"running",startedAt:new Date(),meta:{...identity,attempt},summary:"Renew exact hosted dependency evidence"}});}catch(e){if(e&&typeof e==="object"&&"code" in e&&e.code==="P2002")return false;throw e;}
    }
    try{
      const dependencies=await renewDependencies(ref,bytes);
      if(failedRuntime){
        const current=await readRuntimeClaim(client,input.operationId);
        if(!current||runtimeFailureKind(current,s,input,evidence.snapshotSha256)!==runtimeKind||!sameRuntimeClaim(current,failedRuntime))throw Error("FENCED_RUNTIME_CLAIM_CHANGED");
      }else if(await client.buildRun.findUnique({where:{id:`hosted-runtime:${input.operationId}`},select:{id:true}}))throw Error("FENCED_RUNTIME_ALREADY_CLAIMED");
      await admitPreparedHostedProductionRuntime(client,input,ref,bytes,scope.hostname,evidence.kind==="database");
      if(evidence.kind==="database")await dispatchOwnedHostedDatabasePrivateRuntime(client,input,ref,bytes,dependencies,failedRuntime!==null);
      else await dispatchPreparedHostedPrivateRuntime(client,input,ref,bytes,dependencies,failedRuntime!==null);
      await client.buildRun.updateMany({where:{...claim,status:"running",meta:{equals:{...identity,attempt}}},data:{status:"succeeded",completedAt:new Date(),summary:"Private runtime evidence renewed"}});
    }catch{
      await client.buildRun.updateMany({where:{...claim,status:"running",meta:{equals:{...identity,attempt}}},data:{status:"failed",completedAt:new Date(),errorCode:"HOSTED_RESUME_REVIEW_REQUIRED",summary:"Exact runtime continuation requires review"}});
      return false;
    }
  }
  const committed=await commitPreparedHostedProductionRuntime(client,input,ref,bytes);
  return committed.state==="completed"&&committed.operation.operationId===input.operationId;
}
