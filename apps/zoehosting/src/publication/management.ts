import "server-only";
import { randomUUID } from "node:crypto";

import { prisma } from "@zoeskoul/platform-server/prisma";
import {checkV1Feature} from "../../../zoebuild/src/lib/billing/v1FeatureAccess";
import { pendingIntent } from "./hostedFencedRelease";
import {enqueueHostedManagement,readHostedManagementCommand} from "./hostedManagementCommand";
import { HOSTED_RUNTIME_KIND, HOSTED_RUNTIME_PROVIDER } from "@zoeskoul/hosting-core/hostedActivationEvidence";
import {readRetainedHostedEvidence,readLatestHostedEvidence,compatibleRetainedHostedEvidence,HostedManagementAdmissionError} from "./hostedRetainedReleaseAdmission";
import { isValidReservation } from "../domains/hostedHostname";
import {readHostedPublishedVersions} from "./hostedPublishedVersions";
import {readSupersessionPredecessor} from "./hostedPublicationSupersession";
import {validGeneration} from "@zoeskoul/hosting-core/identity";
const HEX=/^[a-f0-9]{64}$/;
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const reply=(body:Record<string,unknown>,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const fail=(code:string,status:number)=>reply({ok:false,code},status);
function publicUrl(hostname:string,publicOrigin:string){
 const suffix=".sites.zoebuild.test";need(hostname.endsWith(suffix));
 return `https://${hostname.slice(0,-suffix.length)}.${new URL(publicOrigin).hostname}/`;
}
type Scope={ownerId:string;projectId:string;publicOrigin:string;controlOrigin:string};
const where=(s:Scope)=>({id:s.projectId,status:{not:"archived" as const},stackId:"tanstack-start-v1",codeProject:{ownerId:s.ownerId,archivedAt:null}});
function need(v:unknown):asserts v {if(!v)throw new Error("FENCED_HISTORY_INVALID");}
// The read model is committed database history, never proof of public reachability.
async function snapshot(s:Scope){
 return prisma.$transaction(async tx=>{
  const p=await tx.buildProject.findFirst({where:where(s),select:{codeProject:{select:{currentVersion:true}},hostedHostname:{select:{hostname:true}},hostedActivation:{select:{generation:true,deploymentId:true,activationToken:true}}}});
  need(p);const hostname=p.hostedHostname?.hostname??null;need(hostname===null||isValidReservation(hostname));
  const generation=p.hostedActivation?.generation??0n;
  const pending=await tx.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,completedAt:null,supersededBy:null}});
  const latest=await tx.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,completedAt:{not:null}},orderBy:{expectedGeneration:"desc"}});
  need(generation===0n?!latest:latest?.expectedGeneration===generation-1n && latest.requestedByOwnerId===s.ownerId);
  const rows=await tx.buildHostedPublicationOperation.findMany({where:{buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,completedAt:{not:null},targetDeploymentId:{not:null},action:{in:["publish","rollback"]}},distinct:["targetDeploymentId"],orderBy:{expectedGeneration:"desc"},take:3});
  const releases=[];
  for(const row of rows){
   need(hostname);const intent=pendingIntent({...s,hostname},row);need(intent.target&&row.completedAt);
   const t=intent.target;
   const d=await tx.buildDeployment.findFirst({where:{id:t.deploymentId,buildProjectId:s.projectId,sourceVersion:t.sourceVersion,artifactHash:t.artifactHash,providerRef:t.objectSha256,provider:HOSTED_RUNTIME_PROVIDER,kind:HOSTED_RUNTIME_KIND,environment:"production",status:"ready",hostname}});
   need(d);const evidence=await readRetainedHostedEvidence(tx,s,t);
   const runtimeKind=evidence?.kind??"unverified";
   releases.push({deploymentId:t.objectSha256,recordDeploymentId:t.deploymentId,sourceVersion:t.sourceVersion,artifactHash:t.artifactHash,createdAt:d.createdAt.toISOString(),runtimeKind,evidence});
  }
  const {versions,nextPublishedVersion}=await readHostedPublishedVersions(tx,s,generation,releases.map(r=>({deploymentId:r.recordDeploymentId,sourceVersion:r.sourceVersion,artifactHash:r.artifactHash,objectSha256:r.deploymentId})));
  let active: {deploymentId:string;sourceVersion:number;publishedVersion:string;artifactHash:string;deployedAt:string;publicUrl:string;fenced:true;hostname:string}|null=null;
  if(p.hostedActivation?.deploymentId){
   const a=p.hostedActivation;
   need(latest&&latest.requestedByOwnerId===s.ownerId&&latest.targetDeploymentId===a.deploymentId&&latest.activationToken===a.activationToken&&a.activationToken&&hostname);
   const d=releases.find(r=>r.recordDeploymentId===a.deploymentId);need(d&&latest.targetObjectSha256===d.deploymentId&&latest.targetArtifactHash===d.artifactHash&&latest.targetSourceVersion===d.sourceVersion);
   const publishedVersion=versions.get(d.recordDeploymentId);need(publishedVersion);
   active={deploymentId:d.deploymentId,sourceVersion:d.sourceVersion,publishedVersion,artifactHash:d.artifactHash,deployedAt:a.activationToken,publicUrl:publicUrl(hostname,s.publicOrigin),fenced:true as const,hostname};
  } else {need(!p.hostedActivation?.activationToken&&(!latest||latest.action==="unpublish"));}
  if(pending){need(hostname&&pending.expectedGeneration===generation);pendingIntent({...s,hostname},pending);}
  const command=await (await import("./hostedPublicationCommand")).readHostedPublicationCommand(tx,s);
  const supersessionAvailable=!!(pending&&generation===0n&&!active&&command?.status==="failed"&&p.codeProject.currentVersion>=command.sourceVersion&&await readSupersessionPredecessor(tx,s,pending.id,p.codeProject.currentVersion));
  const managementCommand=await readHostedManagementCommand(tx,s);
  const managementBusy=managementCommand?.status==="queued"||managementCommand?.status==="running";
  const managementAvailable=!managementBusy&&!pending&&command?.status!=="queued"&&command?.status!=="running";
  const last=releases[0]?.evidence??null;
  const latestEvidence=last?.kind==="database"?await readLatestHostedEvidence(tx,s,true):last;
  const retained=releases.map(({evidence,...release})=>({...release,publishedVersion:versions.get(release.recordDeploymentId)!,restoreAvailable:managementAvailable&&compatibleRetainedHostedEvidence(last,latestEvidence)&&compatibleRetainedHostedEvidence(evidence,latestEvidence)&&active?.deploymentId!==release.deploymentId}));
  return {hostname,generation,pending,history:{active,releases:retained,managementCommand,nextPublishedVersion,unpublishAvailable:managementAvailable&&!!active,generation:generation.toString(),hostname,publicHostname:hostname?new URL(publicUrl(hostname,s.publicOrigin)).hostname:null,command,pending:pending?{operationId:pending.id,action:pending.action}:null,...(supersessionAvailable?{supersessionAvailable:true}:{}),fenced:true as const,publicHosting:true,retentionLimit:3,browserAccess:true}};
 },{isolationLevel:"RepeatableRead"});
}
export function parseFencedManagement(headers:Headers){
 const action=headers.get("x-zoebuild-release-action");
 const generation=headers.get("x-zoebuild-fenced-generation");
 const target=headers.get("x-zoebuild-release-target");
 const operationId=headers.get("x-zoebuild-fenced-operation");
 if(!validGeneration(generation))return null;
 if(action==="restore"&&target&&HEX.test(target)&&operationId===null)return {action,generation:BigInt(generation),target,operationId};
 if(action==="unpublish"&&target===null&&operationId===null)return {action,generation:BigInt(generation),target,operationId};
 if((action==="recover"||action==="retry")&&target===null&&operationId&&ID.test(operationId))return {action,generation:BigInt(generation),target,operationId};
 return null;
}
export async function manage(s:Scope,req:Pick<Request,"method"|"headers">){
 try{
  const current=await snapshot(s);
  // The paid-plan policy is the same authority used by command admission and the worker.
  // Reading retained history, unpublishing and reconciling an existing operation remain available to its owner.
  const denial=await checkV1Feature(s.ownerId,"publish");
  const visibleHistory=(state:Awaited<ReturnType<typeof snapshot>>)=>({...state.history,publishDenialCode:denial?.code??null,...(denial&&state.history.supersessionAvailable?{supersessionAvailable:false}:{}),
   releases:state.history.releases.map(release=>({...release,restoreAvailable:!denial&&release.restoreAvailable}))});
  if(req.method==="GET")return reply({ok:true,history:visibleHistory(current)});
  const m=parseFencedManagement(req.headers);if(!m)return fail("BUILD_PUBLISH_INPUT_INVALID",400);
  if((m.action==="restore"||m.action==="retry")&&denial)return fail(denial.code,denial.status);

  if(m.generation!==current.generation)return fail("BUILD_FENCED_STALE_GENERATION",409);
  if(current.history.managementCommand?.status==="queued"||current.history.managementCommand?.status==="running")return fail("BUILD_HOSTED_MANAGEMENT_BUSY",409);
  if(!current.hostname)return fail("BUILD_HOSTED_RESERVATION_REQUIRED",409);
  const scope={...s,hostname:current.hostname};
  if(m.action==="recover"||m.action==="retry"){
   if(!current.pending||current.pending.id!==m.operationId)return fail("BUILD_FENCED_PENDING_MISMATCH",409);
   const intent=pendingIntent(scope,current.pending);
   await enqueueHostedManagement(prisma,m.action,intent);
  }else{
   if(current.pending||current.history.command?.status==="queued"||current.history.command?.status==="running")return fail("BUILD_FENCED_OPERATION_PENDING",409);
   if(m.action==="unpublish"){
    if(!current.history.active)return fail("BUILD_FENCED_NOT_ACTIVE",409);
    await enqueueHostedManagement(prisma,"unpublish",{...s,operationId:randomUUID(),expectedGeneration:m.generation,action:"unpublish",target:null});
   }else{
    const target=current.history.releases.find(release=>release.deploymentId===m.target);
    if(!target||!target.restoreAvailable||current.history.active?.deploymentId===target.deploymentId)return fail("BUILD_FENCED_TARGET_INVALID",409);
    await enqueueHostedManagement(prisma,"restore",{...s,operationId:randomUUID(),expectedGeneration:m.generation,action:"rollback",target:{deploymentId:target.recordDeploymentId,sourceVersion:target.sourceVersion,artifactHash:target.artifactHash,objectSha256:target.deploymentId}});
   }
  }
  const after=await snapshot(s);return reply({ok:true,history:visibleHistory(after)},202);
 }catch(error){if(error instanceof Error&&error.message==="HOSTED_MANAGEMENT_COMMAND_BUSY")return fail("BUILD_HOSTED_MANAGEMENT_BUSY",409);if(error instanceof HostedManagementAdmissionError)return fail(error.code,409);return fail("BUILD_FENCED_MANAGEMENT_UNCONFIRMED",503);}
}
