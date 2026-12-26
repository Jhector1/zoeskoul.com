import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx", import.meta.url), "utf8");
const region = (start: string, end: string) => {
  const a = shell.indexOf(start);
  const b = shell.indexOf(end, a + start.length);
  expect(a).toBeGreaterThanOrEqual(0);
  expect(b).toBeGreaterThan(a);
  return shell.slice(a, b);
};
function ordered(source: string, ...parts: string[]) {
  let previous = -1;
  for (const part of parts) {
    const position = source.indexOf(part, previous + 1);
    expect(position, part).toBeGreaterThan(previous);
    previous = position;
  }
}

describe("Reviewed apply receipt scope", () => {
  it("drains prior conversation writes and checks the base token before mutation", () => {
    const guard = region("async function prepareReviewedSourceApply", "async function recordAppliedSourceReceipt");
    ordered(guard, "await historyWritesRef.current", "codeDirtyRef.current", "previewSourceTokenRef.current !== baseVersion", "chatScopeRef.current?.sourceVersion !== baseVersion", "throw new Error");
    const edit = region("async function applyPendingFileEdit", "async function applyPendingPlan");
    ordered(edit, "await prepareReviewedSourceApply(pendingFileEdit.baseVersion)", "/assistant/edit", 'method: "PATCH"');
    const plan = region("async function applyPendingPlan", "<ProjectPublishingProvider");
    ordered(plan, "await prepareReviewedSourceApply(previewSourceVersion)", "/apply-plan", 'method: "POST"');
  });
  it("only records completion after authoritative source and chat verification", () => {
    const receipt = region("async function recordAppliedSourceReceipt", "async function applyPendingFileEdit");
    ordered(receipt, "await ensureChatHistoryLoaded()", "previewSourceTokenRef.current !== savedVersion", "chatScopeRef.current?.sourceVersion !== savedVersion", "throw new Error", "if(serverOwned)", "historyLoadRef.current=null", "await ensureChatHistoryLoaded()", "return;", "addMessage(message)", "await historyWritesRef.current");
    const edit = region("async function applyPendingFileEdit", "async function applyPendingPlan");
    ordered(edit, "discardReviewedProposal()",
      "readZoeMediaPlacementReceipt(data.placement,pendingFileEdit.placementAssetId)",
      'if(placement?.usage!==pendingFileEdit.placementUsage)throw Error("Media placement receipt mismatch.")',
      "await refreshAfterSuccessfulApply(savedVersion, approvedEdits, {...(placement?{placement}:{})",
      "} catch {", "return;", "await recordAppliedSourceReceipt(savedVersion", 'kind:"source-verified"');
    expect(edit).not.toContain('kind:"source-saved"');
    expect(edit).not.toContain("addMessage(");
    const plan = region("async function applyPendingPlan", "<ProjectPublishingProvider");
    ordered(plan, "setPendingPlan(null)", "await refreshAfterSuccessfulApply(payload.apply.sourceVersion)", "return;", "await recordAppliedSourceReceipt(payload.apply.sourceVersion", 'kind:"plan-applied"');
    expect(plan).not.toContain("addMessage(");
  });
  it("keeps post-commit recovery warnings visible after proposals are cleared", () => {
    expect(shell).toContain("!pendingFileEdit && !pendingPlan && applyPlanError");
    expect(shell).toContain('browserIncomplete:data.verification?.outcome==="saved-with-warnings"');
    expect(shell).toContain("Your edits were saved. The completion message could not be saved. Do not reapply.");
    expect(shell).toContain("The plan was saved and loaded, but the completion message could not be saved. Do not reapply.");
  });
});
