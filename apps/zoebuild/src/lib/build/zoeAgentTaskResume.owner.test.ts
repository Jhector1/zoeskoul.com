import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
const edit=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
const tasks=readFileSync(new URL("../../app/api/build/projects/[buildProjectId]/assistant/tasks/route.ts",import.meta.url),"utf8");
const store=readFileSync(new URL("./zoeAgentCheckpointStore.ts",import.meta.url),"utf8");
const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
describe("V1 owner-scoped task resume",()=>{
  it("restores only authenticated server tasks after current source and admission checks",()=>{
    const post=edit.slice(edit.indexOf("export async function executeZoeEdit"),edit.indexOf("export async function applyZoeEdit"));
    for(const token of ["enforceSameOriginPost(req)","getBuildProjectCommand({ access", "project.sourceVersion !== baseVersion","admitV1FreeTextOperation(access,\"edit\")"]){
      expect(post.indexOf(token)).toBeGreaterThanOrEqual(0);expect(post.indexOf(token)).toBeLessThan(post.indexOf("await readOwnedZoeAgentCheckpoint"));}
    expect(post).toContain("prompt=owned.draft.userRequest;conversation=owned.draft.conversation;requestedPage=owned.draft.requestedPage");
    expect(post).toContain("restoreCheckpoint:restored.state");expect(post).toContain("AGENT_CHECKPOINT_FUNDING_CHANGED");
    expect(post).toContain("operationId:meteringOperationId");
  });
  it("lists and exports drafts without generation entitlement or provider dispatch",()=>{
    for(const token of ["requireAuthority:true","getBuildProjectCommand","listOwnedZoeAgentCheckpoints","readOwnedZoeAgentCheckpoint","private, no-store","Content-Disposition"])expect(tasks).toContain(token);
    expect(tasks).not.toContain("generateJsonText");expect(tasks).not.toContain("admitV1FreeTextOperation");
    expect(store).toContain('c."ownerId"=${input.userId}');
  });
  it("only resumes from explicit click and uses the existing proposal review",()=>{
    const resume=shell.slice(shell.indexOf("async function resumeSavedGeneration"),shell.indexOf("async function planChange"));
    expect(resume).toContain('command:"resume_saved"');expect(resume).toContain("operationId:task.id");
    expect(resume).toContain("acceptReviewedProposal(payload.proposal)");expect(resume).toContain("&review=1&checkpointSha256=");
    expect(resume).not.toContain("await control.fetchEdit");expect(resume).not.toContain("await applyPendingFileEdit");
    expect(shell).toContain("onClick={()=>void resumeSavedGeneration(selectedSavedTask)}");
  });
});


it("retries a pending isolated build through the same task without changing the saved source",()=>{
  expect(edit).toContain("let selectedTransport = restored ? null");
  expect(edit).toContain("checkpointStore.preserve(evidence?{...state,verifiedCandidate:evidence}:state,previous)");
  expect(edit).toContain("reconcileVerificationCheckpoint(previous,current.state)");
  expect(edit).toContain('state.phase==="proposal-ready" && previousVerification?.phase==="verification-pending"');
  expect(edit).toContain('previousVerification.verificationPurpose!=="intermediate"');
  expect(edit).toContain("hasRetainableCandidateEvidence(finalEvidence)");
  expect(edit).toContain("sameCheckpointCandidateEdits(state.stagedEdits,evidenceEdits)");
  expect(edit).toContain("verifyBuild:async (proposal,browserChecks)=>");
  expect(tasks).toContain('row.phase==="verification-pending"');
  expect(shell).toContain("Resume verification");
});

it("requires explicit owner resume, current execution and admitted reuse before changing the frozen tool mode",()=>{
  const post=edit.slice(edit.indexOf("export async function executeZoeEdit"),edit.indexOf("export async function applyZoeEdit"));
  expect(post).toContain("const upgradeRequested=resumeRequested && body?.upgradeExistingMedia===true");
  const upgrade=post.indexOf("checkpointStore!.upgradeExistingMedia(restored!.state)");
  for(const token of ["await claimZoeAgentExecution", "await checkpointStore?.read()", "createZoeAgentExistingImageOptimizer", "createZoeAgentMediaTool", "if(mediaOptimization&&!mediaTool)"]){
    expect(post.indexOf(token)).toBeGreaterThanOrEqual(0);expect(post.indexOf(token)).toBeLessThan(upgrade);
  }
  expect(post).toContain("const mediaGeneratePort=!mediaOptimization && mediaTool");
  expect(post).toContain("const outcome=await mediaGeneratePort(intent)");
  expect(post).toContain('if(outcome.state==="ready")await persistActivity');
  expect(post).toContain("AGENT_CHECKPOINT_MEDIA_UPGRADE_RESERVED");
  expect(shell).toContain("resumeSavedGeneration(selectedSavedTask,true)");
  expect(shell).toContain("without new image generation");
});

it("uses the shared reviewed save only for an explicitly authorized verified server proposal",()=>{
  expect(edit).toContain("(backgroundAuthorized&&backgroundSaveRequested||project.sourceVersion===0&&resumeRequested&&body?.autoApplyVerified===true&&!req.signal.aborted&&!disconnected)&&savedTaskId&&execution");
  expect(edit).toContain("mayAutoApplyVerifiedTanstackEdit({enabled:true");
  expect(edit).toContain("await recheckFundingAuthority();\n          await execution.markSaving(saveGrant).catch(deferStorageFailure);\n          const automaticBody=");
  expect(edit).toContain("await applyReviewedEdit(req,ctx,{ownerId:access.userId!,freeFunding,operationId:meteringOperationId,executionId,body:automaticBody})");
  expect(edit).toContain("return applyReviewedEdit(req,ctx);");
  expect(edit).toContain("taskOperation!==automatic.operationId");
  expect(edit).toContain("...(automatic?{executionId:automatic.executionId}:{})");
  expect(shell).toContain("await view.reconcileStalePreview(previewSourceTokenRef.current,false");
  expect(shell).not.toContain("adoptCommittedGeneration(");
  expect(shell).toContain("payload.sourceVersion>previewSourceTokenRef.current");
});


it("resolves resume mode from the authenticated frozen checkpoint before dispatch",()=>{
  const resume=shell.slice(shell.indexOf("async function resumeSavedGeneration"),shell.indexOf("async function planChange"));
  expect(tasks.indexOf('await readOwnedZoeAgentCheckpoint({...scope,operationId})')).toBeLessThan(tasks.indexOf('query.get("resumeMetadata")==="1"'));
  expect(tasks).toContain('sourceScope:state.sourceScope==="standalone-draft"?"standalone-draft":"ordinary"');
  expect(resume.indexOf("&resumeMetadata=1")).toBeLessThan(resume.indexOf("await control.fetchCommand"));
  expect(resume).toContain("resumeOptions=metadataResponse.ok?savedGenerationResumeOptions");
  expect(resume).toContain("if(!resumeOptions)throw Error");
  expect(resume).toContain('command:"resume_saved",confirmed:true,executionId,operationId:task.id,sourceVersion:version');
  expect(resume).toContain("autoContinue:true,autoApply:autoApplyStyles");
});
