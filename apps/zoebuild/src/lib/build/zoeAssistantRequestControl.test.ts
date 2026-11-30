import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createZoeAssistantRequestControl } from "./zoeAssistantRequestControl";

describe("assistant cancellation before source mutation", () => {
  it("aborts once, including fetch consumers of its signal", () => {
    const control = createZoeAssistantRequestControl();
    let aborts = 0;
    control.signal.addEventListener("abort", () => { aborts++; });
    expect(control.cancel()).toBe(true);
    expect(control.cancel()).toBe(false);
    expect(aborts).toBe(1);
    expect(control.signal.aborted).toBe(true);
    expect(() => control.check()).toThrow();
  });
  it("rejects a late result even if its transport ignores cancellation", async () => {
    const control = createZoeAssistantRequestControl();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let writes = 0;
    const finish = async () => {
      await pending;
      control.check();
      control.beginSave();
      writes++;
    };
    const task = finish();
    control.cancel();
    release();
    await expect(task).rejects.toThrow();
    expect(writes).toBe(0);
  });
  it("does not cancel an acknowledged source-save handoff", () => {
    const control = createZoeAssistantRequestControl();
    control.beginSave();
    expect(control.cancel()).toBe(false);
    expect(control.signal.aborted).toBe(false);
    expect(() => control.check()).not.toThrow();
  });
  it("cannot enter saving after stop, and a new request has an independent signal", () => {
    const old = createZoeAssistantRequestControl();
    old.cancel();
    expect(() => old.beginSave()).toThrow();
    const next = createZoeAssistantRequestControl();
    expect(next.signal.aborted).toBe(false);
    expect(() => next.beginSave()).not.toThrow();
  });
  it("keeps cancellation attached to the existing project generation and save lanes", () => {
    const shell = readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx", import.meta.url), "utf8");
    const plan = shell.slice(shell.indexOf("async function planChange("), shell.indexOf("async function refreshAfterSuccessfulApply("));
    expect(plan).toContain("signal: control.signal");
    expect(plan).toContain("signal:control.signal");
    expect(plan.indexOf("control.check();", plan.indexOf("const editResult ="))).toBeLessThan(plan.indexOf("acceptReviewedProposal(editResult.proposal)"));
    expect(plan.indexOf("control.beginSave();")).toBeLessThan(plan.indexOf('await applyPendingFileEdit(editResult.proposal, "fresh-auto")'));
    expect(plan.indexOf("control.check();", plan.indexOf("const plan = await requestZoeBuildPlan"))).toBeLessThan(plan.indexOf("setPendingPlan(plan)"));
    expect(plan).toContain("if (control.signal.aborted)");
    expect(plan).toContain("finally {\n      assistantRequestInFlight.current = false;");
    const apply = shell.slice(shell.indexOf("async function applyPendingFileEdit("), shell.indexOf("async function applyPendingPlan("));
    expect(apply).toContain('method: "PATCH"');
    expect(apply).not.toContain("signal: control.signal");
  });
  it("uses one accessible send/stop button with real cancellation and a saving lock", () => {
    const composer = readFileSync(new URL("../../components/builder/ZoeBuildPromptComposer.tsx", import.meta.url), "utf8");
    expect(composer).toContain('props.requestPhase === "generating" && Boolean(props.onCancel)');
    expect(composer).toContain('type={requestActive ? "button" : "submit"}');
    expect(composer).toContain('disabled={requestActive ? !canCancel : !canSubmit}');
    expect(composer).toContain('onClick={canCancel ? props.onCancel : undefined}');
    expect(composer).toContain('aria-label={actionLabel}');
    expect(composer).toContain('tip={actionLabel} side="top"');
    expect(composer).toContain('"Saving changes…"');
    expect(composer).toContain('"Stop request"');
    expect(composer).toContain('"Send message"');
  });
  it("inherits the themed action color and fixes both circle dimensions", () => {
    const composer = readFileSync(new URL("../../components/builder/ZoeBuildPromptComposer.tsx", import.meta.url), "utf8");
    const button = composer.slice(composer.indexOf("const buildButton = ("), composer.indexOf("  return (\n    <div className=\"zb-composer-wrap\">"));
    const css = readFileSync(new URL("../../components/builder/ZoeBuildPromptActionButton.module.css", import.meta.url), "utf8");
    expect(button).toContain('className={`zb-build-button ${actionButtonStyles.circle}`}');
    expect(css).toContain("button.circle.circle:global(.zb-build-button)");
    expect(button).not.toMatch(/background(?:Color)?\s*:/);
    expect(css).not.toMatch(/(?:background(?:-color)?|color)\s*:/);
    for (const dimension of ["width", "height", "inline-size", "block-size"]) {
      for (const prefix of ["", "min-", "max-"]) {
        expect(css).toContain(`${prefix}${dimension}: 36px !important;`);
      }
    }
    expect(css).toContain("box-sizing: border-box !important;");
    expect(css).toContain("flex: 0 0 36px !important;");
    expect(css).toContain("border-radius: 50% !important;");
    expect(css).toContain("place-items: center !important;");
  });
});
