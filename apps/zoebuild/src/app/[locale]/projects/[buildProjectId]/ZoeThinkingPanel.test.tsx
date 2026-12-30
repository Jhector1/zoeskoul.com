import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { deriveZoeThinkingActivity } from "./zoeThinkingActivity";

// This file intentionally has no component import: ZoeBuild's existing
// Vitest/Vite setup preserves Next.js JSX, which Vite import-analysis cannot
// parse without a dedicated TSX transform. Production TSX is typechecked
// separately; these assertions execute the component's shared display logic.
describe("E17D1 quiet and truthful Zoé activity", () => {
  it("hides completed activity after successful apply clears its summary", () => {
    const result = deriveZoeThinkingActivity({busy:false, phase:"checking", summary:"   "});
    expect(result.visible).toBe(false);
  });

  it("shows a real operation phase, not an invented completion percentage", () => {
    const result = deriveZoeThinkingActivity({busy:true, phase:"model_requested", summary:""});
    expect(result.visible).toBe(true);
    expect(result.state).toBe("active");
    expect(result.message).toBe("Preparing the requested changes");
    expect(result.message).not.toContain("% complete");
  });

  it("preserves real model-supplied text and normalizes the compact preview", () => {
    const result = deriveZoeThinkingActivity({busy:true, phase:"model_requested", summary:"  Checking  styles\n and  layout  "});
    expect(result.cleaned).toBe("Checking  styles\n and  layout");
    expect(result.summaryPreview).toBe("Checking styles and layout");
  });

  it("marks prepared proposals as ready, not applied", () => {
    const result = deriveZoeThinkingActivity({busy:false, phase:"proposal_validated", summary:"Proposal prepared"});
    expect(result.ready).toBe(true);
    expect(result.message).toBe("Changes are ready to review");
    expect(result.eyebrow).toBe("Proposal ready");
  });

  it("never treats ended local submission or observation as a generation outcome", () => {
    for (const phase of ["checking","model_requested","build_verification"] as const) {
      const result = deriveZoeThinkingActivity({busy:false,phase,summary:"Submitting to the independent worker…"});
      expect(result.visible).toBe(false);
      expect(result.ready).toBe(false);
      expect(result.state).toBe("idle");
      expect(result.message).toBe("");
    }
  });

  it("shows only authentic model commentary in the existing active phase", () => {
    const commentary="I will implement the restaurant menu.";
    const input={busy:true,phase:"model_requested" as const,summary:"",commentary};
    expect(deriveZoeThinkingActivity(input).commentary).toBe(commentary);
    expect(deriveZoeThinkingActivity({...input,phase:"build_verification"}).commentary).toBe("");
    expect(deriveZoeThinkingActivity({...input,busy:false}).commentary).toBe("");
    expect(deriveZoeThinkingActivity({...input,commentary:"x".repeat(1000)}).commentary).toHaveLength(800);
    expect(deriveZoeThinkingActivity({...input,commentary:undefined}).commentary).toBe("");
  });

  it("suppresses source and structured progress in the activity panel",()=>{
    const result=deriveZoeThinkingActivity({busy:true,phase:"model_requested",summary:'{"kind":"stage","edits":[]}',commentary:'import {x} from "y";'});
    expect(result.cleaned).toBe("");expect(result.commentary).toBe("");expect(result.message).toBe("Preparing the requested changes");
  });
  it("keeps the production TSX wired to the tested state and truthful summary label", () => {
    const tsx = readFileSync(new URL("./ZoeThinkingPanel.tsx", import.meta.url), "utf8");
    expect(tsx).toContain("deriveZoeThinkingActivity({ busy, phase, summary, commentary })");
    expect(tsx).toContain("data-state={activity.state}");
    expect(tsx).toContain("Model-supplied activity summary");
    expect(tsx).toContain("!busy && cleaned ? (");
    expect(tsx).toContain('<details className={styles.details}>');
    expect(tsx).toContain('<summary>Activity details</summary>');
    expect(tsx).toContain("Model-supplied summary, not private reasoning.");
    expect(tsx).toContain("const phaseMessage = busy && statusMessage ? statusMessage : message");
    expect(tsx).toContain("key={phaseMessage}");
    expect(tsx).toContain("busy && cleaned && !activity.commentary");
    expect(tsx).toContain('<MathMarkdown content={activity.commentary} className={messageStyles.markdown} allowImages={false} />');
    expect(tsx).toContain('from "@zoeskoul/learner-workspace/ui/markdown/MathMarkdown"');
    expect(tsx).toContain("<MathMarkdown content={cleaned} allowImages={false} />");
    expect(tsx).not.toContain("<p>{cleaned}</p>");
    expect(tsx).not.toContain("No changes were applied by this request.");
  });
});

// Durable history and live activity share the existing assistant Markdown styles.
it("renders sanitized commentary in both durable history lanes using MathMarkdown", () => {
  const row = readFileSync(new URL("./ZoeChatActivityRow.tsx", import.meta.url), "utf8");
  expect(row).toContain('from "@zoeskoul/learner-workspace/ui/markdown/MathMarkdown"');
  expect(row).toContain('publicZoeActivityText(activity.text)');
  expect(row).toContain('publicZoeActivityText(activity.publicUpdate,400)');
  expect(row).toContain('<MathMarkdown content={text} className={messageStyles.markdown} allowImages={false}/>');
  expect(row).toContain('<MathMarkdown content={publicUpdate} className={messageStyles.markdown} allowImages={false}/>');
  expect(row).not.toContain('dangerouslySetInnerHTML');
  expect(row).toContain('ZOE_VERIFICATION_ACTIVITY_LABELS[check]');
});

it("hands confirmed commands to the existing watcher and preserves explicit error paths",()=>{
  const shell=readFileSync(new URL("./ProjectBuilderShell.tsx",import.meta.url),"utf8");
  expect(shell).toContain('acknowledgeDurableCommand(projectId,result.executionId,"generation")');
  expect(shell).toContain('acknowledgeDurableCommand(projectId,accepted.receipt.executionId,"verification")');
  expect(shell).toContain('acknowledgeDurableCommand(projectId,executionId,"approval")');
  expect(shell).toContain('[props.project.buildProjectId,props.project.stackId,watchHandoff]');
  expect(shell).toContain('setObservedWatchHandoff(watchHandoff)');
  expect(shell).toContain('submissionDisabled={!composer.canSubmit}');
  expect(shell).toContain('pendingWatchHandoff&&!assistantChecking');
  expect(shell).toContain('busy={assistantChecking||Boolean(durableActivityMessage)}');
  expect(shell).toContain('statusMessage={durableActivityMessage??undefined}');
  expect(shell).toContain('summary={durableActivityMessage?"":thinkingSummary}');
  expect(shell).not.toContain('pendingWatchHandoff&&!assistantChecking?<p');
  expect(shell).toContain('const durableActivityMessage=watchUnavailable?null:');
  expect(shell).not.toContain('Checking saved generation status');
  expect(shell).toContain('Generation status unavailable.');
  expect(shell).toContain('pendingWatchHandoff.kind==="generation"?"Request receipt confirmed. Synchronizing generation status…"');
  expect(shell).toContain('Verification command confirmed. Synchronizing status; no new AI generation was authorized.');
  expect(shell).toContain('result.status==="failed"||result.status==="canceled"');
  expect(shell).toContain('Verification receipt not confirmed');
  expect(shell).not.toContain('Instruction accepted by the independent worker. Progress updates automatically.');
});
