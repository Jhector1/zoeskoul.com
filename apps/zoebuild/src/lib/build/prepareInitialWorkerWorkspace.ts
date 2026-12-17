import "server-only";
import {randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import type {BuildProjectReadPort} from "@zoeskoul/build-application";
import {BuildPreparationError,inspectProjectOwnedDependencyPreparation} from "@zoeskoul/build-preparation";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {readActiveInitialWorkspaceExecution} from "./initialWorkspaceAuthority";
import {prepareDependencyLockWorkspace} from "./bootstrapBuildProjectLockfile";
import {executeTrustedDependencyLockBootstrapAtRunner} from "./buildExecutorValidation";
import {requireRunnerActorKey} from "../server/runnerActorKey";
import {readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";

type Project=NonNullable<Awaited<ReturnType<BuildProjectReadPort["getOwnedBuildProject"]>>>;
export async function prepareInitialWorkerWorkspace(input:{client:PrismaClient;ownerId:string;buildProjectId:string;operationId:string;executionId:string;project:Project;workspace:WorkspaceStateV2}):Promise<WorkspaceStateV2>{
 const fail=()=>new BuildPreparationError("BUILD_PREPARATION_INVALID","Initial candidate execution or checkpoint changed.");
 const {client,project,workspace,ownerId,buildProjectId,operationId}=input;
 if(project.sourceVersion!==0||project.buildProjectId!==buildProjectId||project.specification?.stackId!=="tanstack-start-v1")throw fail();
 const check=async()=>{
  if(!await readActiveInitialWorkspaceExecution(client,input))throw fail();
  const draft=await readOwnedZoeAgentCheckpoint({client,userId:ownerId,buildProjectId,operationId});
  if(!draft||draft.sourceVersion!==0||!draft.draft.funding||!draft.draft.state.stagedEdits.length||draft.draft.state.sourceScope==="standalone-draft")throw fail();
  return draft.contentSha256;
 };
 const checkpoint=await check();
 const files=(w:WorkspaceStateV2)=>new Map(w.nodes.flatMap(n=>n.kind==="file"&&!n.binary?[[pathOf(w.nodes,n.id),n.content] as const]:[]));
 const secret=process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET;
 const approved=(w:WorkspaceStateV2)=>inspectProjectOwnedDependencyPreparation({projectId:buildProjectId,files:files(w),secret})==="already-approved";
 // Check the original seal before replacing it. Reuse already approved bytes.
 approved(project.workspace);
 const prepared=approved(workspace)?workspace:await prepareDependencyLockWorkspace(project,workspace,{actorKey:await requireRunnerActorKey(ownerId),execute:executeTrustedDependencyLockBootstrapAtRunner,nodeId:randomUUID(),now:Date.now(),reconcileExisting:true,approvalSecret:secret,allowUncommitted:true});
 if(!approved(prepared)||await check()!==checkpoint)throw fail();
 return prepared;
}
