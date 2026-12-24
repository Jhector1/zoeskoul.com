import {savedRepairAllowsEdits} from "./zoeSavedRepairScope";
import {readStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import type {BrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
import type { buildZoeCapabilityEvidence } from "./zoeCapabilityEvidence";
import { parseAiJsonText } from "@zoeskoul/ai-json";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { BuildWorkspaceMutationError } from "./buildWorkspaceMutation";
import { makeZoeEditClarification } from "./zoeEditClarification";
import { runZoeProjectAgent } from "./zoeProjectAgentLoop";
import { ZoeEditInputError, type ZoeSourceEditProposal } from "./zoeTargetedSourceEdit";
import { prepareTanstackReviewedEdit, resolveTanstackRequestedPage } from "./zoeTanstackEditProposal";
import { isTanstackSourceWorkspace, standaloneNativeToolIssue } from "./zoeTanstackSourcePolicy";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import { listZoeEditableFiles } from "./zoeTargetedSourceEdit";
import type { TanstackCandidateBuildVerification } from "./zoeTanstackWorkerCandidate";
import { classifyZoeAgentBuildFeedback } from "./zoeAgentBuildFeedback";
import {isZoeAgentVerificationInterruption} from "./zoeAgentCheckpointState";

export type TanstackAgentProposalOutcome =
  | Readonly<{kind: "proposal"; proposal: ZoeSourceEditProposal; reasoningSummary?: string}>
  | Readonly<{kind: "clarification"; clarification: string}>;

/**
 * One canonical Zoe project-inspection agent, one TanStack-only proposal policy.
 * The caller owns authorization, billing and the verified reviewed-PATCH commit.
 * Uses only the caller-provided isolated verifier; never promotes source or
 * trusts model-supplied source hashes.
 */
export async function generateTanstackAgentProposal(input: Readonly<{
  workspace: WorkspaceStateV2;
  project: Readonly<{
    title: string; stackId: string | null; sourceVersion: number; activePath: string | null;
  }>;
  userRequest: string;
  conversation: readonly unknown[];
  requestedPage: string | null;
  system: string;
  capabilityEvidence?: ReturnType<typeof buildZoeCapabilityEvidence>;
  generate: Parameters<typeof runZoeProjectAgent>[0]["generate"];
  targetedInitialInspection?: boolean;
  contextPayloadBytes?:number;
  mediaTool?: Parameters<typeof runZoeProjectAgent>[0]["mediaTool"];
  shopifyDiscovery?: Parameters<typeof runZoeProjectAgent>[0]["shopifyDiscovery"];
  databaseSchema?: Parameters<typeof runZoeProjectAgent>[0]["databaseSchema"];
  mediaOptimization?: true;
  functionalVerification?: true;
  publicProgress?: true;
  mediaGenerate?: Parameters<typeof runZoeProjectAgent>[0]["mediaGenerate"];
  optionalImageGeneration?: true;
  recoverModelStep?: Parameters<typeof runZoeProjectAgent>[0]["recoverModelStep"];
  checkpoint?: Parameters<typeof runZoeProjectAgent>[0]["checkpoint"];
  restoreCheckpoint?: Parameters<typeof runZoeProjectAgent>[0]["restoreCheckpoint"];
  resumeCheckpoint?: boolean;
  verificationOnly?: true;
  /** Existing isolated Runner verifier, supplied only by the authorized server route. */
  verifyBuild?: (proposal:ZoeSourceEditProposal,browserChecks?:BrowserFunctionalChecks)=>Promise<TanstackCandidateBuildVerification>;
  requireRuntimeReceipt?: boolean;
  savedRepairPaths?:readonly string[];
  /** Additional server-owned constraint for an exact media selection; final only. */
  validateFinalEdits?: (edits:readonly {content:string}[])=>void;
}>): Promise<TanstackAgentProposalOutcome> {
  if (input.project.stackId !== "tanstack-start-v1") {
    throw new ZoeEditInputError("BUILD_EDIT_STACK_UNSUPPORTED", "Only registered TanStack Start projects can be edited.");
  }
  const paths = new Set(input.workspace.nodes.filter(n => n.kind === "file")
    .map(n => pathOf(input.workspace.nodes, n.id)));
  if (!isTanstackSourceWorkspace(paths)) {
    throw new ZoeEditInputError("BUILD_EDIT_STACK_UNSUPPORTED", "The TanStack source entry files are missing.");
  }
  // Reject model-selected malformed, private, or dynamic routes before any paid call.
  const requestedPage = input.requestedPage !== null ? resolveTanstackRequestedPage(input.workspace, input.requestedPage) : null;
  const observed:{passed?:TanstackCandidateBuildVerification}={};
  const editablePaths=new Set(listZoeEditableFiles(input.workspace,null).map(file=>file.path));
  const validate=(candidate:Readonly<{summary:string;edits:readonly {path:string;content:string;create:boolean}[];fullyReadPaths:readonly string[]}>,intermediate=false)=>{
    try {
      if(input.savedRepairPaths&&candidate.edits.some(edit=>edit.create||!input.savedRepairPaths!.includes(edit.path)))return "SAVED_REPAIR_SCOPE_CHANGED";
      prepareTanstackReviewedEdit({workspace:input.workspace,baseVersion:input.project.sourceVersion,
        requestedPage:intermediate?null:input.requestedPage,summary:candidate.summary,drafts:candidate.edits,
        fullyInspectedPaths:candidate.fullyReadPaths});
      if(!intermediate)input.validateFinalEdits?.(candidate.edits);
      return null;
    }catch(error){
      if(error instanceof ZoeEditInputError || error instanceof BuildWorkspaceMutationError)return error.code;
      throw error;
    }
  };
  const output = await runZoeProjectAgent({
    workspace: input.workspace, project: input.project,
    userRequest: input.userRequest, conversation: input.conversation,
    system: input.system, generate: input.generate, capabilityEvidence: input.capabilityEvidence,
    recoverModelStep: input.recoverModelStep,
    ...(input.savedRepairPaths?{savedRepairPaths:input.savedRepairPaths}:{}),
    checkpoint: input.checkpoint,
    restoreCheckpoint: input.restoreCheckpoint,
    resumeCheckpoint: input.resumeCheckpoint,
    verificationOnly: input.verificationOnly,
    contextPayloadBytes:input.contextPayloadBytes,
    ...(input.mediaTool?{mediaTool:input.mediaTool}:{}),
    ...(input.shopifyDiscovery?{shopifyDiscovery:input.shopifyDiscovery}:{}),
    ...(input.databaseSchema?{databaseSchema:input.databaseSchema}:{}),
    ...(input.functionalVerification?{functionalVerification:true as const}:{}),
    ...(input.publicProgress?{publicProgress:true as const}:{}),
    ...(input.mediaOptimization?{mediaOptimization:true as const}:{}),
    ...(input.mediaGenerate?{mediaGenerate:input.mediaGenerate}:{}),
    ...(input.optionalImageGeneration?{optionalImageGeneration:true as const}:{}),
    ...(input.verifyBuild ? {preferFinalVerification:true as const,validateIntermediateCandidate:(candidate:Parameters<typeof validate>[0])=>validate(candidate,true),verifyCandidate:async (candidate:Parameters<NonNullable<Parameters<typeof runZoeProjectAgent>[0]["verifyCandidate"]>>[0])=>{
      if(input.savedRepairPaths&&!savedRepairAllowsEdits({savedVersion:input.project.sourceVersion,paths:input.savedRepairPaths},candidate.edits))throw new ZoeEditInputError("SAVED_REPAIR_SCOPE_CHANGED","The repair exceeded its approved source files.");
      const reviewed=prepareTanstackReviewedEdit({workspace:input.workspace,baseVersion:input.project.sourceVersion,
        requestedPage:candidate.verificationPurpose==="intermediate"?null:input.requestedPage,summary:candidate.summary,drafts:candidate.edits,
        fullyInspectedPaths:candidate.fullyReadPaths});
      const result=await input.verifyBuild!(reviewed,candidate.browserChecks);
      const feedback=classifyZoeAgentBuildFeedback(result,input.project.sourceVersion,
        new Set([...editablePaths,...reviewed.edits.map(edit=>edit.path)]),input.requireRuntimeReceipt===true,input.mediaOptimization===true,candidate.browserChecks);
      if(feedback.state==="passed" && candidate.verificationPurpose!=="intermediate")observed.passed=result;
      if(feedback.state==="paused" && result.sourceVersion===input.project.sourceVersion){
        const interruption={verificationId:result.verificationId,reason:result.reason,verifierState:result.state,...(result.preparationCode?{preparationCode:result.preparationCode}:{}),...(result.recovery?{attempt:result.recovery.attempt,maxAttempts:result.recovery.maxAttempts,nextEligibleAt:result.recovery.nextEligibleAt,deadlineAt:result.recovery.deadlineAt,...(result.recovery.stage==="preparation"?{recoveryStage:result.recovery.stage}:{})}:{})};
        if(isZoeAgentVerificationInterruption(interruption))return {...feedback,verificationInterruption:interruption};
      }
      return feedback;
    }} : {}),
    ...(input.targetedInitialInspection ? {initialInspection:{
      preferredPath:requestedPage?.exists ? requestedPage.path : input.project.activePath,
      requestedPage,
    }} : {}),
    validateCandidate:candidate=>validate(candidate),
  });
  const parsed = parseAiJsonText<unknown>(output.text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ZoeEditInputError("BUILD_EDIT_AI_INVALID", "Zoé did not return a valid source-edit proposal.");
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.edits)) {
    throw new ZoeEditInputError("BUILD_EDIT_AI_INVALID", "Zoé did not provide a valid edit list.");
  }
  if (record.edits.length === 0) {
    // Existing terminal non-source reply carrier: chat receives the exact
    // server-generated result, not a fabricated clarification or edit proposal.
    if(output.databaseInspection!==undefined)return {kind:"clarification",clarification:output.databaseInspection};
    return {kind:"clarification", clarification:makeZoeEditClarification(record.summary)};
  }
  // Never accept model-claimed beforeSha256, permissions or build-verification fields.
  const proposal = prepareTanstackReviewedEdit({
    workspace: input.workspace, baseVersion: input.project.sourceVersion,
    requestedPage: input.requestedPage,
    summary: typeof record.summary === "string" ? record.summary : "Proposed TanStack source changes",
    drafts: record.edits as Array<{path:string;content:string;create:boolean}>,
    fullyInspectedPaths: output.fullyReadPaths,
  });
  if(input.savedRepairPaths&&!savedRepairAllowsEdits({savedVersion:input.project.sourceVersion,paths:input.savedRepairPaths},proposal.edits))throw new ZoeEditInputError("SAVED_REPAIR_SCOPE_CHANGED","The repair exceeded its approved source files.");
  const verified=observed.passed;
  // Informational evidence only. The reviewed PATCH remains independently
  // authorized and validates its own candidate. No browser-provided receipt
  // or model claim can authorize a save.
  const verifiedMessage=verified?.runtimeSmoke?.state==="passed" && verified.runtimeSmoke.functionalVerification
    ? `Isolated candidate build, HTTP runtime, browser smoke and ${verified.runtimeSmoke.functionalVerification.stepsPassed} selected functional steps passed. Other interactions are not verified.`
    : verified?.browser==="smoke-passed"
    ? "Isolated candidate build, HTTP runtime and home-page browser smoke passed. Functional interactions are not verified."
    : verified?.runtimeSmoke?.state==="passed"
    ? "Isolated candidate build and HTTP runtime smoke passed. Browser behavior is not verified."
    : "Isolated candidate build passed. Browser behavior is not verified.";
  return {kind:"proposal",proposal:verified ? {...proposal,
    summary:proposal.summary.replace(/ Production build and browser rendering are not verified\.$/,` ${verifiedMessage}`),
    buildVerification:{state:"passed",sourceVersion:verified.sourceVersion,snapshotSha256:verified.snapshotSha256,
      artifactSha256:verified.artifactSha256,reason:verified.reason,message:verifiedMessage,browser:verified.browser}}
    : proposal,reasoningSummary:output.metadata.reasoningSummary};
}

/** Internal GEN9F draft authoring entrypoint. It shares the original model,
 * source tools, checkpoint loop and canonical assembler, but cannot return a
 * reviewed proposal or invoke a build. No public route admits this scope yet.
 * A later database-aware verifier must own execution and promotion. */
type StandaloneDraftInput = Pick<Parameters<typeof runZoeProjectAgent>[0],
  "workspace"|"project"|"userRequest"|"conversation"|"generate"|"capabilityEvidence"|"contextPayloadBytes"|"recoverModelStep"|"restoreCheckpoint"|"resumeCheckpoint"|"maxSteps"|"publicProgress"|"requireStandaloneVerificationPlan"|"standaloneFunctionalTesting"> &
  Readonly<{checkpoint:NonNullable<Parameters<typeof runZoeProjectAgent>[0]["checkpoint"]>;requestedPage?:string|null}>;
export async function generateStandaloneApplicationDraft(input:StandaloneDraftInput) {
  const {workspace,project}=input;
  if(project.stackId!=="tanstack-start-v1" || !isTanstackSourceWorkspace(new Set(workspace.nodes.filter(n=>n.kind==="file").map(n=>pathOf(workspace.nodes,n.id)))))
    throw new ZoeEditInputError("BUILD_EDIT_STACK_UNSUPPORTED","Standalone drafts require canonical TanStack source.");
  const sourceScope="standalone-draft" as const;
  const requestedPage=input.requestedPage==null?null:resolveTanstackRequestedPage(workspace,input.requestedPage);
  const assemble=(candidate:Readonly<{summary:string;edits:readonly {path:string;content:string;create:boolean}[];fullyReadPaths:readonly string[]}>)=>
    prepareTanstackReviewedEdit({workspace,baseVersion:project.sourceVersion,summary:candidate.summary,drafts:candidate.edits,fullyInspectedPaths:candidate.fullyReadPaths,requestedPage:input.requestedPage,sourceScope});
  const nativeIssue=(edits:Parameters<typeof assemble>[0]["edits"])=>{
    const saved=new Map(workspace.nodes.flatMap(n=>n.kind==="file"&&!n.binary?[[pathOf(workspace.nodes,n.id),n.content] as const]:[]));
    for(const edit of edits)saved.set(edit.path,edit.content);
    return standaloneNativeToolIssue(saved.get("package.json")??"",saved.keys());
  };
  const finish=(candidate:Parameters<typeof assemble>[0])=>{
    if(!candidate.edits.length)return {state:"clarification" as const,clarification:makeZoeEditClarification(candidate.summary)};
    const prepared=assemble(candidate);
    return {state:"unverified-draft" as const,baseVersion:prepared.baseVersion,summary:candidate.summary,
      edits:prepared.edits.map(({path,beforeSha256,content,create})=>({path,beforeSha256,content,...(create?{create:true as const}:{})}))};
  };
  const restored=input.restoreCheckpoint;
  if(restored){
    if(restored.sourceScope!==sourceScope || restored.phase!=="working" || restored.verifiedCandidate || restored.proposalSummary!==undefined)
      throw new ZoeEditInputError("BUILD_EDIT_INVALID","The stored task is not an unverified standalone draft.");
    const last=restored.observations.at(-1);
    const digest=candidateCommitRequestDigest([...restored.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)));
    const value=last?.response as {state?:unknown;summary?:unknown;stagedFileCount?:unknown}|undefined;
    if(last?.action==="standalone-draft-prepared" && last.arguments.draftSha256===digest && value?.state==="unverified-draft" && typeof value.summary==="string" && value.stagedFileCount===restored.stagedEdits.length){
      const issue=nativeIssue(restored.stagedEdits);
      if(!issue){
        if(input.requireStandaloneVerificationPlan&&!readStandaloneDraftVerificationPlan(restored))throw new ZoeEditInputError("BUILD_EDIT_INVALID","A completed standalone draft requires a valid verification plan before compilation.");
        return finish({summary:value.summary,edits:restored.stagedEdits,fullyReadPaths:restored.fullyReadPaths});
      }
      throw new ZoeEditInputError("BUILD_DEPENDENCY_DRAFT_INVALID",issue.instruction);
    }
  }
  const output=await runZoeProjectAgent({
    workspace,project,userRequest:input.userRequest,conversation:input.conversation,generate:input.generate,capabilityEvidence:input.capabilityEvidence,
    system:"Prepare only the requested application source in the private standalone draft. No execution, save, dependency approval, resource allocation or deployment is authorized. Use the existing TanStack Start runtime and standard PostgreSQL/Prisma application data boundary. Implement application-owned authentication only when requested or necessary. Do not use real credentials or the ZoeBuild platform database. Preserve existing behavior and migration history. Use the same agent inspection, staging and exact patch tools. Report the result as unverified source, not a working deployment.",
    ...(requestedPage?{initialInspection:{preferredPath:requestedPage.exists?requestedPage.path:project.activePath,requestedPage}}:{}),
    sourceScope,checkpoint:input.checkpoint,restoreCheckpoint:restored,resumeCheckpoint:input.resumeCheckpoint,requireStandaloneVerificationPlan:input.requireStandaloneVerificationPlan,standaloneFunctionalTesting:input.standaloneFunctionalTesting,
    ...(input.publicProgress?{publicProgress:true as const}:{}),
    maxSteps:input.maxSteps,contextPayloadBytes:input.contextPayloadBytes,recoverModelStep:input.recoverModelStep,
    validateCandidate:candidate=>{
      try{assemble(candidate);return nativeIssue(candidate.edits)?"BUILD_DEPENDENCY_DRAFT_INVALID":null;}catch(error){if(error instanceof ZoeEditInputError || error instanceof BuildWorkspaceMutationError)return error.code;throw error;}
    },
  });
  const parsed=parseAiJsonText<{summary:string;edits:Array<{path:string;content:string;create:boolean}>}>(output.text);
  return finish({summary:parsed.summary,edits:parsed.edits,fullyReadPaths:output.fullyReadPaths});
}
