import "server-only";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,type PrismaClient} from "@zoeskoul/db";
import type {HostedPublicationTarget} from "./hostedPublicationRecovery";
import {parseExpectedMigrationHistory} from "./standaloneVerificationMigrationJournal";

type Scope=Readonly<{projectId:string;ownerId:string}>;
type Reader=Pick<PrismaClient,"buildHostedPublicationOperation"|"buildRun">;
const DATABASE="zoebuild-hosted-production-database-v1";
const RUNTIME="zoebuild-hosted-private-runtime-v1";
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const SHA=/^[a-f0-9]{64}$/;
export class HostedManagementAdmissionError extends Error {
 constructor(readonly code:"BUILD_HOSTED_ROLLBACK_UNVERIFIED"|"BUILD_FENCED_OPERATION_PENDING"){super(code);this.name="HostedManagementAdmissionError";}
}
export type RetainedDatabaseBinding=Readonly<{resourceId:string;allocationId:string;database:string;clusterSystemId:string}>;
type EvidenceBase=Readonly<{sourceOperationId:string;snapshotSha256:string;target:HostedPublicationTarget}>;
export type RetainedHostedEvidence=(EvidenceBase&{kind:"static"})|(EvidenceBase&{kind:"database";binding:RetainedDatabaseBinding;history:NonNullable<ReturnType<typeof parseExpectedMigrationHistory>>});
function bindingFor(projectId:string,value:unknown):RetainedDatabaseBinding|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const b=value as Record<string,unknown>;
 if(Object.keys(b).length!==4||typeof b.resourceId!=="string"||!ID.test(b.resourceId)||typeof b.allocationId!=="string"||!/^[a-f0-9]{32}$/.test(b.allocationId)||typeof b.clusterSystemId!=="string"||!/^\d{1,20}$/.test(b.clusterSystemId)||b.database!==deriveAppDatabaseNames(projectId,"production",b.allocationId).database)return null;
 return {resourceId:b.resourceId,allocationId:b.allocationId,database:b.database as string,clusterSystemId:b.clusterSystemId};
}
/** Exact original immutable receipts, not the current editor revision or a rollback's operation ID. */
export async function readRetainedHostedEvidence(client:Reader,s:Scope,target:HostedPublicationTarget):Promise<RetainedHostedEvidence|null>{
 const source=await client.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,action:"publish",completedAt:{not:null},activationToken:{not:null},targetDeploymentId:target.deploymentId,targetSourceVersion:target.sourceVersion,targetArtifactHash:target.artifactHash,targetObjectSha256:target.objectSha256},orderBy:{expectedGeneration:"desc"},select:{id:true}});
 if(!source||!ID.test(source.id))return null;
 const where={buildProjectId:s.projectId,sourceVersion:target.sourceVersion,status:"succeeded" as const,errorCode:null,completedAt:{not:null}};
 const [database,runtime]=await Promise.all([
  client.buildRun.findFirst({where:{...where,id:`hosted-db:${source.id}`,provider:DATABASE,operation:"migrate"},select:{meta:true}}),
  client.buildRun.findFirst({where:{...where,id:`hosted-runtime:${source.id}`,provider:RUNTIME,operation:"deploy"},select:{meta:true}}),
 ]);
 const m=database?.meta,q=runtime?.meta;
 if(!m||typeof m!=="object"||Array.isArray(m)||!q||typeof q!=="object"||Array.isArray(q)||typeof m.snapshotSha256!=="string"||!SHA.test(m.snapshotSha256)||typeof m.databaseRequired!=="boolean")return null;
 const identity={ownerId:s.ownerId,operationId:source.id,deploymentId:target.deploymentId,snapshotSha256:m.snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256};
 const receipt={state:"private-runtime-ready",projectId:s.projectId,operationId:source.id,objectSha256:target.objectSha256,publicRouting:false,databaseAdmitted:m.databaseRequired};
 const base={sourceOperationId:source.id,snapshotSha256:m.snapshotSha256,target};
 if(m.databaseRequired){
  const history=parseExpectedMigrationHistory(m.history),binding=bindingFor(s.projectId,m.binding);
  if(!history||!binding||!isDeepStrictEqual(m,{kind:DATABASE,...identity,databaseRequired:true,history,binding,runtime:"not-admitted"})||!isDeepStrictEqual(q,{kind:RUNTIME,...identity,databaseRequired:true,binding,receipt}))return null;
  return {...base,kind:"database",binding,history};
 }
 return isDeepStrictEqual(m,{kind:DATABASE,...identity,databaseRequired:false,history:[],binding:null,runtime:"not-admitted"})&&isDeepStrictEqual(q,{kind:RUNTIME,...identity,receipt})?{...base,kind:"static"}:null;
}
export async function readRetainedHostedRuntimeKind(client:Reader,s:Scope,target:HostedPublicationTarget):Promise<"static"|"database"|"unverified">{
 return (await readRetainedHostedEvidence(client,s,target))?.kind??"unverified";
}
export async function readLatestHostedEvidence(client:Reader,s:Scope,publicationOnly:boolean):Promise<RetainedHostedEvidence|null>{
 const latest=await client.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,action:publicationOnly?"publish":{in:["publish","rollback"]},completedAt:{not:null},activationToken:{not:null}},orderBy:{expectedGeneration:"desc"},select:{targetDeploymentId:true,targetSourceVersion:true,targetArtifactHash:true,targetObjectSha256:true}});
 if(!latest||!latest.targetDeploymentId||!latest.targetSourceVersion||!latest.targetArtifactHash||!latest.targetObjectSha256)return null;
 return readRetainedHostedEvidence(client,s,{deploymentId:latest.targetDeploymentId,sourceVersion:latest.targetSourceVersion,artifactHash:latest.targetArtifactHash,objectSha256:latest.targetObjectSha256});
}
/** Only the canonical append-only production migration history can authorize an older runtime.
 * The caller must still compare the newest receipt to the actual open database. */
export function compatibleRetainedHostedEvidence(target:RetainedHostedEvidence|null,latest:RetainedHostedEvidence|null):boolean{
 if(!target||!latest||target.kind!==latest.kind)return false;
 if(target.kind==="static")return true;
 return latest.kind==="database"&&isDeepStrictEqual(target.binding,latest.binding)&&target.history.length<=latest.history.length&&target.history.every((m,i)=>isDeepStrictEqual(m,latest.history[i]));
}
export async function assertHostedRollbackEvidence(client:Reader,s:Scope,target:HostedPublicationTarget){
 const [prior,retained]=await Promise.all([readLatestHostedEvidence(client,s,false),readRetainedHostedEvidence(client,s,target)]);
 if(!prior||!retained||prior.kind!==retained.kind)throw new HostedManagementAdmissionError("BUILD_HOSTED_ROLLBACK_UNVERIFIED");
 if(retained.kind==="static")return {retained,latest:retained};
 const latest=await readLatestHostedEvidence(client,s,true);
 if(latest?.kind!=="database"||!compatibleRetainedHostedEvidence(prior,latest)||!compatibleRetainedHostedEvidence(retained,latest))throw new HostedManagementAdmissionError("BUILD_HOSTED_ROLLBACK_UNVERIFIED");
 return {retained,latest};
}
