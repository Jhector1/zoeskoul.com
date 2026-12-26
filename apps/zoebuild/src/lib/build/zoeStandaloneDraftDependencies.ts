import {prepareCompatibleProject} from "@zoeskoul/build-preparation";
import type {StandalonePreparationObserver} from "./zoeStandalonePreparationDiagnostic";
import {requiresCandidateCommerceVerification} from "@zoeskoul/build-executor-contracts";
import {bindStandaloneDraftVerificationPlan,readStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {agentCommitEditsDigest} from "./zoeAgentCommitOutcome";
import "server-only";
import {randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {getBuildProjectCommand,type BuildAccessSnapshot,type BuildProjectReadPort} from "@zoeskoul/build-application";
import {BuildPreparationError,canonicalProjectDependencyManifest,inspectProjectOwnedDependencyPreparation,createRegisteredWorkerVerificationJob,PROJECT_DEPENDENCY_APPROVAL_PATH} from "@zoeskoul/build-preparation";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {createPrismaZoeAgentCheckpointStore,readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import type {ZoeStandaloneDependencyPreparation} from "./zoeAgentCheckpointState";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import {prepareTanstackReviewedEdit} from "./zoeTanstackEditProposal";
import {applyZoeEditsToWorkspace} from "./zoeTargetedSourceEdit";
import {requireRunnerActorKey} from "../server/runnerActorKey";
import {prepareDependencyLockWorkspace,type BuildDependencyLockExecutor} from "./bootstrapBuildProjectLockfile";
import {checkZoeAgentExecution} from "./zoeAgentExecution";
import {measureZoeAssistantPhase} from "./zoeAssistantPerformance";
import {expectedStandaloneDevelopmentHistory} from "./standaloneDevelopmentSchemaAdmission";

/** Internal only: the authenticated, funded caller must hold its existing
 * execution admission; the existing execution is checked before/after IO. Approval is the exact
 * authenticated checkpoint digest, not model/browser-supplied manifest bytes.
 * This service may retain private checkpoint metadata, never save project source,
 * allocate a database, compile, or authorize promotion. */
export async function prepareOwnedStandaloneDraftDependencies(input:Readonly<{
  access:BuildAccessSnapshot; buildProjectId:string; reader:BuildProjectReadPort;
  client:PrismaClient; operationId:string; baseVersion:number;
  approvedCheckpointSha256:string;
  /** Existing admitted execution, not a new operation. */
  executionId:string;
  /** Server-owned diagnostic correlation only; never part of an approval or metered request. */
  performanceRequestId?:string;
  onPreparationStage?:StandalonePreparationObserver;
  execute:BuildDependencyLockExecutor;
}>){
  // Keep the exact execution/access scope stable for the private recheck handle.
  input=Object.freeze({...input,access:Object.freeze({...input.access,entitlements:Object.freeze([...input.access.entitlements])})});
  input.onPreparationStage?.("scope");
  const fail=()=>new BuildPreparationError("BUILD_PREPARATION_INVALID", "Standalone draft approval or source scope changed.");
  const userId=input.access.userId?.trim();
  if(!userId || !input.operationId.startsWith(`zb:edit:${input.buildProjectId}:`) || !Number.isSafeInteger(input.baseVersion) || input.baseVersion<0 ||
    !/^[a-f0-9]{64}$/.test(input.approvedCheckpointSha256))throw fail();
  const assertActive=()=>checkZoeAgentExecution({client:input.client,userId,buildProjectId:input.buildProjectId,
    executionId:input.executionId,operationId:input.operationId,sourceVersion:input.baseVersion});
  const trace=input.performanceRequestId?{requestId:input.performanceRequestId}:{};
  const readProject=()=>measureZoeAssistantPhase("candidate_project_read",()=>getBuildProjectCommand({access:input.access,buildProjectId:input.buildProjectId,reader:input.reader}),trace);
  const readDraft=()=>measureZoeAssistantPhase("candidate_checkpoint_read",()=>readOwnedZoeAgentCheckpoint({client:input.client,userId,buildProjectId:input.buildProjectId,operationId:input.operationId}),trace);
  await assertActive();
  if(input.baseVersion===0&&!await (await import("./initialWorkspaceAuthority")).readActiveInitialWorkspaceExecution(input.client,{ownerId:userId,buildProjectId:input.buildProjectId,operationId:input.operationId,executionId:input.executionId}))throw fail();
  const project=await readProject();
  if(!project || project.buildProjectId!==input.buildProjectId || project.status==="archived" || project.sourceVersion!==input.baseVersion ||
    project.stackId!=="tanstack-start-v1" || project.specification?.stackId!=="tanstack-start-v1")throw fail();
  const sourceSha256=candidateCommitRequestDigest(project.workspace);
  const stored=await readDraft();
  if(!stored || stored.sourceVersion!==input.baseVersion || stored.contentSha256!==input.approvedCheckpointSha256 || !stored.draft.funding)throw fail();
  const state=stored.draft.state;
  readStandaloneDraftVerificationPlan(state);
  let currentCheckpointSha256=stored.contentSha256;
  const last=state.observations.at(-1);
  const completion=last?.response as {state?:unknown;summary?:unknown;stagedFileCount?:unknown}|undefined;
  if(state.sourceScope!=="standalone-draft" || state.phase!=="working" || state.verifiedCandidate!==undefined || state.proposalSummary!==undefined ||
    !state.stagedEdits.length || last?.action!=="standalone-draft-prepared" ||
    last.arguments.draftSha256!==candidateCommitRequestDigest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path))) ||
    completion?.state!=="unverified-draft" || typeof completion.summary!=="string" || completion.stagedFileCount!==state.stagedEdits.length)throw fail();
  input.onPreparationStage?.("draft-assembly");
  const base=prepareCompatibleProject(project.workspace,project.sourceVersion,project.stackId).workspace;
  const prepared=prepareTanstackReviewedEdit({workspace:base,baseVersion:project.sourceVersion,summary:completion.summary,
    drafts:state.stagedEdits,fullyInspectedPaths:state.fullyReadPaths,requestedPage:stored.draft.requestedPage,sourceScope:"standalone-draft"});
  const editsSha256=agentCommitEditsDigest(prepared.edits);if(!editsSha256)throw fail();
  const candidate=prepareCompatibleProject(applyZoeEditsToWorkspace(base,prepared.edits,"standalone-draft"),project.sourceVersion,project.stackId!).workspace;
  const textFiles=(w:WorkspaceStateV2)=>new Map(w.nodes.flatMap(n=>n.kind==="file"&&!n.binary?[[pathOf(w.nodes,n.id),n.content] as const]:[]));
  const before=textFiles(project.workspace),after=textFiles(candidate);
  const savedHasMigrationSql=[...before.keys()].some(p=>p.startsWith("prisma/migrations/")&&p.endsWith("/migration.sql"));
  const savedMigrationHistory=savedHasMigrationSql ? expectedStandaloneDevelopmentHistory([...before].map(([path,content])=>({path,content}))) : [];
  const secret=process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET;
  // Authenticate any retained seal BEFORE replacing it. Never silently repair a forged one.
  const previous=inspectProjectOwnedDependencyPreparation({projectId:project.buildProjectId,files:before,secret});
  const sameManifest=canonicalProjectDependencyManifest(before.get("package.json")??"")===canonicalProjectDependencyManifest(after.get("package.json")??"");
  const draftSha256=candidateCommitRequestDigest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)));
  const specificationSha256=candidateCommitRequestDigest(project.specification);
  const retained=state.standaloneDependencyPreparation;
  if(retained&&(retained.sourceSha256!==sourceSha256||retained.specificationSha256!==specificationSha256||retained.draftSha256!==draftSha256))throw fail();
  const actorKey=await requireRunnerActorKey(userId);
  const recheck=()=>measureZoeAssistantPhase("candidate_recheck",async()=>{
    await assertActive();
    // Both reads are independently owner-scoped. Preserve the execution
    // checks on both sides; neither read authorizes mutation or dispatch.
    const [current,checkpoint]=await Promise.all([readProject(),readDraft()]);
    if(!current || current.buildProjectId!==project.buildProjectId || current.status==="archived" || current.stackId!==project.stackId ||
      current.sourceVersion!==input.baseVersion || candidateCommitRequestDigest(current.workspace)!==sourceSha256 ||
      !current.specification || candidateCommitRequestDigest(current.specification)!==specificationSha256 ||
      !checkpoint || checkpoint.sourceVersion!==input.baseVersion || checkpoint.contentSha256!==currentCheckpointSha256)throw fail();
    await assertActive();
  },trace);
  await recheck();
  const reused=previous==="already-approved"&&sameManifest;
  const dependencyMode=reused?"reused" as const:"resolved" as const;
  if(retained&&retained.dependencyMode!==dependencyMode)throw fail();
  input.onPreparationStage?.("dependency-bootstrap");
  const workspace=reused?candidate:await prepareDependencyLockWorkspace(project,candidate,{
    actorKey,execute:input.execute,nodeId:randomUUID(),now:Date.now(),reconcileExisting:true,approvalSecret:secret,...(input.baseVersion===0?{allowUncommitted:true as const}:{}),
    ...(retained?{retainedLock:{lockfile:retained.lockfile,approval:retained.approval}}:{})});
  input.onPreparationStage?.("dependency-validation");
  if(inspectProjectOwnedDependencyPreparation({projectId:project.buildProjectId,files:textFiles(workspace),secret})!=="already-approved")throw fail();
  const request=createRegisteredWorkerVerificationJob({workspace,specification:project.specification,sourceVersion:project.sourceVersion,buildProjectId:project.buildProjectId});
  const snapshotSha256=candidateCommitRequestDigest({files:request.files,binaryFiles:request.binaryFiles??[]});
  const preparedFiles=textFiles(workspace),lockfile=preparedFiles.get("pnpm-lock.yaml"),approval=preparedFiles.get(PROJECT_DEPENDENCY_APPROVAL_PATH);
  if(typeof lockfile!=="string"||typeof approval!=="string")throw fail();
  const commerceRequired=requiresCandidateCommerceVerification(request.files,project.specification.requirements.commerce);
  const preparation:ZoeStandaloneDependencyPreparation={format:1,sourceSha256,specificationSha256,draftSha256,snapshotSha256,dependencyMode,lockfile,approval,...(commerceRequired?{commerceRequired:true as const}:{})};
  input.onPreparationStage?.("checkpoint-retention");
  await recheck();
  if(retained){
    if(JSON.stringify(retained)!==JSON.stringify(preparation))throw fail();
  }else{
    const store=createPrismaZoeAgentCheckpointStore({client:input.client,userId,buildProjectId:input.buildProjectId,operationId:input.operationId,
      sourceVersion:input.baseVersion,userRequest:stored.draft.userRequest,conversation:stored.draft.conversation,requestedPage:stored.draft.requestedPage,funding:stored.draft.funding,executionId:input.executionId});
    currentCheckpointSha256=await store.retainStandaloneDependencies(state,preparation);
  }
  await recheck();
  // The exact prepared workspace must be consumed by the later verifier. The
  // digest is correlation only, not a signed build receipt or a save grant.
  return {state:"dependencies-prepared-unverified" as const,ownerId:userId,projectId:project.buildProjectId,
    baseVersion:input.baseVersion,operationId:input.operationId,editsSha256,checkpointSha256:currentCheckpointSha256,
    workspaceSha256:candidateCommitRequestDigest(workspace),snapshotSha256,dependencyMode,recovered:!!retained,workspace,request,
    specification:structuredClone(project.specification),savedHasMigrationSql,savedMigrationHistory,
    verificationPlan:bindStandaloneDraftVerificationPlan({...state,standaloneDependencyPreparation:preparation},snapshotSha256),assertCurrent:recheck};
}
