import "server-only";
import {createHash,randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import type {BuildProjectReadPort} from "@zoeskoul/build-application";
import {PROJECT_DEPENDENCY_APPROVAL_PATH,BuildPreparationError,inspectProjectOwnedDependencyPreparation} from "@zoeskoul/build-preparation";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {readActiveInitialWorkspaceExecution} from "./initialWorkspaceAuthority";
import {prepareDependencyLockWorkspace} from "./bootstrapBuildProjectLockfile";
import {executeTrustedDependencyLockBootstrapAtRunner} from "./buildExecutorValidation";
import {requireRunnerActorKey} from "../server/runnerActorKey";
import {readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import {verificationRetryDraftDigest} from "./zoeVerificationRetryPolicy";

// Process-local acceleration only. Neither the generation worker nor an
// attestation request can inherit another operation's source or authority.
// Reapply the signed lock through the same verifier on every cache hit.
type SignedLock={lockfile:string;approval:string};
const initialLocks=new Map<string,{expires:number;pending:Promise<SignedLock>}>();
type Project=NonNullable<Awaited<ReturnType<BuildProjectReadPort["getOwnedBuildProject"]>>>;
export async function prepareInitialWorkerWorkspace(input:{client:PrismaClient;ownerId:string;buildProjectId:string;operationId:string;executionId:string;project:Project;workspace:WorkspaceStateV2;workingDraftSha256?:string}):Promise<WorkspaceStateV2>{
 const fail=()=>new BuildPreparationError("BUILD_PREPARATION_INVALID","Initial candidate execution or checkpoint changed.");
 const {client,project,workspace,ownerId,buildProjectId,operationId}=input;
 if(project.sourceVersion!==0||project.buildProjectId!==buildProjectId||project.specification?.stackId!=="tanstack-start-v1")throw fail();
 const check=async()=>{
  if(!await readActiveInitialWorkspaceExecution(client,input))throw fail();
  const draft=await readOwnedZoeAgentCheckpoint({client,userId:ownerId,buildProjectId,operationId});
  if(!draft||draft.sourceVersion!==0||!draft.draft.funding||!draft.draft.state.stagedEdits.length||draft.draft.state.sourceScope==="standalone-draft")throw fail();
  if(input.workingDraftSha256!==undefined){
    const state=draft.draft.state;
    if(state.pendingImage||state.sourceScope||state.databaseSchemaBinding||state.shopifyDiscoveryBinding||
      verificationRetryDraftDigest(state)!==input.workingDraftSha256)throw fail();
    return input.workingDraftSha256;
  }
  return draft.contentSha256;
 };
 const checkpoint=await check();
 const files=(w:WorkspaceStateV2)=>new Map(w.nodes.flatMap(n=>n.kind==="file"&&!n.binary?[[pathOf(w.nodes,n.id),n.content] as const]:[]));
 const secret=process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET;
 const approved=(w:WorkspaceStateV2)=>inspectProjectOwnedDependencyPreparation({projectId:buildProjectId,files:files(w),secret})==="already-approved";
 // Check the original seal before replacing it. Reuse already approved bytes.
 approved(project.workspace);
 let prepared=workspace;
 if(!approved(workspace)){
  const source=files(workspace);
  const key=createHash("sha256").update(JSON.stringify([ownerId,buildProjectId,operationId,secret,
    source.get("package.json"),source.get("pnpm-lock.yaml"),source.get(PROJECT_DEPENDENCY_APPROVAL_PATH)])).digest("hex");
  const options={actorKey:await requireRunnerActorKey(ownerId),execute:executeTrustedDependencyLockBootstrapAtRunner,
    nodeId:randomUUID(),now:Date.now(),reconcileExisting:true,approvalSecret:secret,allowUncommitted:true as const};
  const hit=initialLocks.get(key);
  if(hit&&hit.expires>Date.now()){
    const retainedLock=await hit.pending;
    prepared=await prepareDependencyLockWorkspace(project,workspace,{...options,retainedLock});
  }else{
    const pending=(async()=>{
      prepared=await prepareDependencyLockWorkspace(project,workspace,options);
      const result=files(prepared);
      const lockfile=result.get("pnpm-lock.yaml"),approval=result.get(PROJECT_DEPENDENCY_APPROVAL_PATH);
      if(!lockfile||!approval||!approved(prepared))throw fail();
      return {lockfile,approval};
    })();
    if(initialLocks.size>=8)initialLocks.delete(initialLocks.keys().next().value!);
    initialLocks.set(key,{pending,expires:Date.now()+300_000});
    try{
      const lock=await pending;
      if(lock.lockfile.length>512*1024&&initialLocks.get(key)?.pending===pending)initialLocks.delete(key);
    }catch(error){
      if(initialLocks.get(key)?.pending===pending)initialLocks.delete(key);
      throw error;
    }
  }
 }
 if(!approved(prepared)||await check()!==checkpoint)throw fail();
 return prepared;
}
