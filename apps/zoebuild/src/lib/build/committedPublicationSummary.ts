import {HOSTED_RUNTIME_KIND,HOSTED_RUNTIME_PROVIDER} from "./hostedActivationEvidence";

/** A dashboard badge represents the exact committed release, not a health probe.
 * The owner-scoped list reader supplies these fields from a single snapshot. */
export function committedPublishedSourceVersion(row:{id:string;stackId:string|null;hostedHostname:{hostname:string}|null;
  hostedActivation:{generation:bigint;deploymentId:string|null;activationToken:string|null;deployment:{id:string;buildProjectId:string;sourceVersion:number;artifactHash:string|null;providerRef:string|null;provider:string;kind:string;environment:string;status:string;hostname:string|null}|null}|null;
  hostedPublicationOperations:readonly {requestedByOwnerId:string;expectedGeneration:bigint;action:string;targetDeploymentId:string|null;targetSourceVersion:number|null;targetArtifactHash:string|null;targetObjectSha256:string|null;activationToken:string|null}[]},ownerId:string):number|null {
  const a=row.hostedActivation,d=a?.deployment,o=row.hostedPublicationOperations[0],h=row.hostedHostname?.hostname;
  if(row.stackId!=="tanstack-start-v1"||!h||!a||!d||!o||a.generation<=0n||!a.activationToken||
    o.requestedByOwnerId!==ownerId||o.expectedGeneration!==a.generation-1n||!["publish","rollback"].includes(o.action)||
    o.activationToken!==a.activationToken||a.deploymentId!==d.id||o.targetDeploymentId!==d.id||d.buildProjectId!==row.id||
    d.provider!==HOSTED_RUNTIME_PROVIDER||d.kind!==HOSTED_RUNTIME_KIND||d.environment!=="production"||d.status!=="ready"||d.hostname!==h||
    !Number.isSafeInteger(d.sourceVersion)||d.sourceVersion<=0||o.targetSourceVersion!==d.sourceVersion||
    !d.artifactHash||!/^[a-f0-9]{64}$/.test(d.artifactHash)||o.targetArtifactHash!==d.artifactHash||
    !d.providerRef||!/^[a-f0-9]{64}$/.test(d.providerRef)||o.targetObjectSha256!==d.providerRef)return null;
  return d.sourceVersion;
}
