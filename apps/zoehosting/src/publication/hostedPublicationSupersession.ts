import "server-only";
import {isDeepStrictEqual} from "node:util";
import type {PrismaClient} from "@zoeskoul/db";
import {readHostedDatabasePreparationEvidence} from "./hostedRetainedReleaseAdmission";
import type {HostedPublicationTarget} from "@zoeskoul/hosting-core/hostedPublicationRecovery";

const ID=/^[A-Za-z0-9_-]{4,128}$/;
const SHA=/^[a-f0-9]{64}$/;
type Reader=Pick<PrismaClient,"buildHostedPublicationOperation"|"buildRun">;
type Scope=Readonly<{ownerId:string;projectId:string}>;
function need(v:unknown):asserts v{if(!v)throw Error("HOSTED_PUBLICATION_SUPERSESSION_DENIED");}
/** The predecessor must have a successful exact database preparation and a
 * terminal failed dependency-renewal claim. An exact terminal failed static
 * runtime claim may be considered for supersession (never redispatch), but
 * this is only platform eligibility, not proof of no host-side effects.
 * The existing restricted host admission CAS must independently reject any
 * activation, prepared runtime, grants, or unmatched container inventory
 * before the successor can dispatch. Preserve the original claim/history.
 * Database or ambiguous/mismatched claims remain ineligible. */
export async function readSupersessionPredecessor(client:Reader,s:Scope,previousId:string,sourceVersion:number,successorId:string|null=null){
 need(ID.test(previousId)&&Number.isSafeInteger(sourceVersion)&&sourceVersion>0&&(successorId===null||ID.test(successorId)&&successorId!==previousId));
 const previous=await client.buildHostedPublicationOperation.findFirst({where:{id:previousId,buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,completedAt:null,activationToken:null,supersededBy:successorId}});
 if(!previous||previous.targetSourceVersion===null||previous.targetSourceVersion>=sourceVersion||!previous.targetDeploymentId||!previous.targetArtifactHash||!previous.targetObjectSha256||!ID.test(previous.targetDeploymentId)||!SHA.test(previous.targetArtifactHash)||!SHA.test(previous.targetObjectSha256))return null;
 const target:HostedPublicationTarget={deploymentId:previous.targetDeploymentId,sourceVersion:previous.targetSourceVersion,artifactHash:previous.targetArtifactHash,objectSha256:previous.targetObjectSha256};
 // Do not automatically chain an ambiguous second replacement: its host
 // predecessor may still be the original admission. Reconciliation is needed.
 if(await client.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,supersededBy:previousId},select:{id:true}}))return null;
 const resume=await client.buildRun.findFirst({where:{id:`hosted-resume:${previousId}`,buildProjectId:s.projectId,sourceVersion:target.sourceVersion,provider:"zoebuild-hosted-publication-resume-v1",operation:"deploy",status:"failed",completedAt:{not:null},errorCode:"HOSTED_RESUME_REVIEW_REQUIRED"},select:{meta:true}});
 const m=resume?.meta;
 if(!m||typeof m!=="object"||Array.isArray(m)||m.ownerId!==s.ownerId||m.operationId!==previousId||m.objectSha256!==target.objectSha256)return null;
 const evidence=await readHostedDatabasePreparationEvidence(client,s,target,previousId);
 if(!evidence)return null;
 const runtime=await client.buildRun.findUnique({where:{id:`hosted-runtime:${previousId}`},select:{id:true,buildProjectId:true,sourceVersion:true,provider:true,operation:true,status:true,errorCode:true,completedAt:true,meta:true}});
 if(runtime){
  const provider="zoebuild-hosted-private-runtime-v1";
  const identity={kind:provider,ownerId:s.ownerId,operationId:previousId,deploymentId:target.deploymentId,snapshotSha256:evidence.snapshotSha256,artifactHash:target.artifactHash,objectSha256:target.objectSha256};
  if(evidence.kind!=="static"||runtime.id!==`hosted-runtime:${previousId}`||runtime.buildProjectId!==s.projectId||runtime.sourceVersion!==target.sourceVersion||runtime.provider!==provider||runtime.operation!=="deploy"||runtime.status!=="failed"||runtime.errorCode!=="HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED"||!runtime.completedAt||!isDeepStrictEqual(runtime.meta,identity))return null;
 }
 return {previous,target,evidence};
}
