import "server-only";
import type {Prisma} from "@zoeskoul/db";
import type {HostedPublicationTarget} from "@zoeskoul/hosting-core/hostedPublicationRecovery";

type Scope=Readonly<{projectId:string;ownerId:string}>;
type Reader=Pick<Prisma.TransactionClient,"buildHostedPublicationOperation">;
/** Public versions are display identities, not CAS generations. Only new,
 * completed publication operations consume a number. Retain journal rows even
 * when their runtime artifacts age out. Rollback selects the latest original
 * publication of that exact retained deployment, never a new version. */
export function publishedVersionForOrdinal(ordinal:number):string {
 if(!Number.isSafeInteger(ordinal)||ordinal<1)throw Error("HOSTED_PUBLICATION_VERSION_INVALID");
 return `1.${ordinal-1}`;
}
export async function readHostedPublishedVersions(client:Reader,s:Scope,generation:bigint,targets:readonly HostedPublicationTarget[]){
 const where={buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,action:"publish",completedAt:{not:null},activationToken:{not:null},supersededBy:null,targetDeploymentId:{not:null},expectedGeneration:{lt:generation}} as const;
 const total=await client.buildHostedPublicationOperation.count({where});
 const versions=new Map<string,string>();
 // At most the already authorized retained targets; no full journal hydration.
 for(const t of targets){
  const original=await client.buildHostedPublicationOperation.findFirst({where:{...where,targetDeploymentId:t.deploymentId,targetSourceVersion:t.sourceVersion,targetArtifactHash:t.artifactHash,targetObjectSha256:t.objectSha256},orderBy:{expectedGeneration:"desc"},select:{expectedGeneration:true}});
  if(!original)throw Error("HOSTED_PUBLICATION_VERSION_EVIDENCE_MISSING");
  const ordinal=await client.buildHostedPublicationOperation.count({where:{...where,expectedGeneration:{lte:original.expectedGeneration}}});
  if(ordinal>total)throw Error("HOSTED_PUBLICATION_VERSION_INVALID");
  versions.set(t.deploymentId,publishedVersionForOrdinal(ordinal));
 }
 return {versions,nextPublishedVersion:publishedVersionForOrdinal(total+1)};
}
