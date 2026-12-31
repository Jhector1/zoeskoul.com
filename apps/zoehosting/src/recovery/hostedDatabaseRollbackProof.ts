import {databaseAuthority} from "../authority/admission";
import "server-only";
import {isDeepStrictEqual} from "node:util";
import {initialProductionRuntimeFenceBinding,type PrismaClient} from "@zoeskoul/db";
import {configuredStandaloneDatabaseAdmin,readOwnedProductionDatabaseBinding,verifyStandaloneDatabaseAdmission} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {checkV1Feature} from "../../../zoebuild/src/lib/billing/v1FeatureAccess";
import {productionHostedScope} from "../authority/hostedProductionPolicy";
import {verifyOpenProductionMigrationRuntime} from "../../../zoebuild/src/lib/build/standaloneVerificationMigrationJournal";
import {assertHostedRollbackEvidence,HostedManagementAdmissionError} from "../publication/hostedRetainedReleaseAdmission";
import {isValidReservation} from "../domains/hostedHostname";
import type {PendingHostedPublication,HostedPublicationTarget} from "@zoeskoul/hosting-core/hostedPublicationRecovery";
export const HOSTED_ROLLBACK_PROOF_PROVIDER="zoebuild-hosted-rollback-proof-v1";
type Input=Extract<PendingHostedPublication,{target:HostedPublicationTarget}>&{ownerId:string};
const deny=()=>new HostedManagementAdmissionError("BUILD_HOSTED_ROLLBACK_UNVERIFIED");
/** Read-only preflight before creating the fenced operation. No vault, DDL,
 * data copy, privilege change, restore or allocation. Revalidate exact pending
 * intent on explicit retry; no new journal or proof on retry. */
export async function prepareHostedRollbackProof(client:PrismaClient,input:Input,retry=false){
 if(input.action!=="rollback")throw deny();
 const evidence=await assertHostedRollbackEvidence(client,input,input.target);
 const {retained,latest}=evidence;
 if(retained.kind==="static")return null;
 if(latest.kind!=="database")throw deny();
 const {ownerId,projectId,operationId,expectedGeneration,target}=input;
 const owned={id:projectId,status:{not:"archived" as const},stackId:"tanstack-start-v1",codeProject:{ownerId,archivedAt:null}};
 const project=await client.buildProject.findFirst({where:owned,select:{codeProject:{select:{currentVersion:true}},hostedHostname:{select:{hostname:true}}}});
 const hostname=project?.hostedHostname?.hostname;
 if(!project||!hostname||!isValidReservation(hostname))throw deny();
 const sourceVersion=project.codeProject.currentVersion;
 const pendingWhere={id:operationId,requestedByOwnerId:ownerId,expectedGeneration,action:"rollback",targetDeploymentId:target.deploymentId,targetSourceVersion:target.sourceVersion,targetArtifactHash:target.artifactHash,targetObjectSha256:target.objectSha256};
 const authorize=async()=>{
  if(!productionHostedScope(projectId,ownerId,process.env)||await checkV1Feature(ownerId,"publish")||await checkV1Feature(ownerId,"database"))return false;
  const p=await client.buildProject.findFirst({where:{...owned,codeProject:{...owned.codeProject,currentVersion:sourceVersion},hostedHostname:{is:{hostname}}},select:{hostedActivation:{select:{generation:true}}}});
  if(!p||(p.hostedActivation?.generation??0n)!==expectedGeneration)return false;
  const pending=await client.buildHostedPublicationOperation.findFirst({where:{buildProjectId:projectId,completedAt:null,supersededBy:null},select:{id:true}});
  if(retry?pending?.id!==operationId:!!pending)return false;
  if(retry&&!await client.buildHostedPublicationOperation.findFirst({where:{...pendingWhere,buildProjectId:projectId,completedAt:null,supersededBy:null,activationToken:null},select:{id:true}}))return false;
  return !await client.buildRun.findFirst({where:{buildProjectId:projectId,provider:"zoebuild-hosted-publication-command-v1",operation:"deploy",status:{in:["queued","running"]}},select:{id:true}});
 };
 const admin=configuredStandaloneDatabaseAdmin(process.env);
 if(!await authorize())throw deny();
 await verifyStandaloneDatabaseAdmission(client,admin);
 const scope={ownerId,projectId,sourceVersion,environment:"production" as const};
 const binding=await readOwnedProductionDatabaseBinding(databaseAuthority(client),scope,admin.fence,retained.binding.resourceId);
 if(!isDeepStrictEqual(binding,retained.binding)||!await authorize())throw deny();
 await verifyOpenProductionMigrationRuntime({scope,admin,database:binding.database,allocationId:binding.allocationId,fenceBinding:initialProductionRuntimeFenceBinding(projectId,binding.allocationId),history:latest.history,authorize});
 if(!await authorize())throw deny();
 const meta={kind:HOSTED_ROLLBACK_PROOF_PROVIDER,ownerId,operationId,expectedGeneration:expectedGeneration.toString(),sourceOperationId:retained.sourceOperationId,latestSourceOperationId:latest.sourceOperationId,hostname,deploymentId:target.deploymentId,sourceVersion:target.sourceVersion,artifactHash:target.artifactHash,objectSha256:target.objectSha256,snapshotSha256:retained.snapshotSha256,binding:{...binding},history:latest.history.map(m=>({...m}))};
 if(retry){
  const proof=await client.buildRun.findFirst({where:{id:`hosted-rollback:${operationId}`,buildProjectId:projectId,provider:HOSTED_ROLLBACK_PROOF_PROVIDER,operation:"deploy",sourceVersion:target.sourceVersion,status:"succeeded",completedAt:{not:null},errorCode:null},select:{meta:true}});
  if(!isDeepStrictEqual(proof?.meta,meta))throw deny();
 }
 return {hostname,snapshotSha256:retained.snapshotSha256,meta};
}
export type HostedDatabaseRollbackProof=NonNullable<Awaited<ReturnType<typeof prepareHostedRollbackProof>>>;
