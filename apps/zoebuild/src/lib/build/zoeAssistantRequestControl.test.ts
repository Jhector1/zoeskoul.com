import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createZoeAssistantRequestControl, requestZoeAgentStop, zoeComposerRequestPhase } from "./zoeAssistantRequestControl";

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
    const plan=shell.slice(shell.indexOf("async function planChange("),shell.indexOf("async function launchRetainedInitial("));
    const submit=readFileSync(new URL("./zoeFreshEditorSubmission.ts",import.meta.url),"utf8");
    expect(plan).toContain("return submitFreshEditorCommand(submission,resumed,onAccepted,repair,automaticRepair)");
    expect(plan).toContain("signal:control.signal");
    expect(plan).toContain("control.check();if(!stillCurrent())return;");
    expect(plan.indexOf("const result=await submitFreshZoeEditorCommand")).toBeLessThan(plan.indexOf("onAccepted?.()"));
    expect(plan).toContain("acknowledgeDurableCommand(projectId,result.executionId,\"generation\")");
    expect(plan).not.toMatch(/control\.fetchEdit\(|applyPendingFileEdit\(|readAssistantEditReply\(|\/assistant\/intent/);
    expect(submit).toContain("await control.fetchCommand(");
    expect(submit).toContain("executionId,stopUrl");
    expect(submit).toContain("receipt(await observed.json()");
    const resume=shell.slice(shell.indexOf("async function resumeSavedGeneration("),shell.indexOf("async function planChange("));
    expect(resume).toContain("signal:control.signal");
    expect(resume).toContain("await control.fetchCommand");
    expect(resume).toContain('command:"resume_saved"');
    expect(resume).toContain("new URLSearchParams");
    expect(resume).toContain("control.check();if(!stillCurrent())return");
    expect(resume).toContain("acceptReviewedProposal(payload.proposal)");
    expect(resume).not.toMatch(/applyPendingFileEdit\(|fetchEdit\(|readAssistantEditReply\(/);
    expect(shell).toContain("await view.reconcileStalePreview(previewSourceTokenRef.current,false");
    expect(plan).toContain("if(control.signal.aborted)");
    expect(plan).toContain("assistantRequestInFlight.current=false;assistantControlRef.current=null");
    const apply = shell.slice(shell.indexOf("async function applyPendingFileEdit("), shell.indexOf("async function applyPendingPlan("));
    expect(apply).toContain('method: "PATCH"');
    expect(apply).not.toContain("signal: control.signal");
  });
  it("uses one accessible send/stop button with real cancellation and a saving lock", () => {
    const composer = readFileSync(new URL("../../components/builder/ZoeBuildPromptComposer.tsx", import.meta.url), "utf8");
    expect(composer).toContain('props.requestPhase === "generating" && Boolean(props.onCancel)');
    expect(composer).toContain('type={requestActive ? "button" : "submit"}');
    expect(composer).toContain('disabled={!canCancel && (props.promptLocked || requestActive || !canSubmit)}');
    expect(composer).toContain('if (props.requestPhase || props.promptLocked) return;');
    expect(composer).toContain('readOnly={props.promptLocked}');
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
        expect(css).toContain(`${prefix}${dimension}: var(--zb-prompt-action-size, 36px) !important;`);
      }
    }
    expect(css).toContain("box-sizing: border-box !important;");
    expect(css).toContain("flex: 0 0 var(--zb-prompt-action-size, 36px) !important;");
    expect(css).toContain("border-radius: var(--zb-prompt-action-radius, 50%) !important;");
    expect(css).toContain("place-items: center !important;");
  });
});

it("sends Stop independently of the aborted generation and targets only its exact execution",async()=>{
  const calls:Array<{url:string;init:RequestInit}>=[];
  const prior=globalThis.fetch;
  globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init:init!});return new Response(JSON.stringify({ok:true,executionState:"stopping"}),{status:200});};
  try{
    const control=createZoeAssistantRequestControl();
    await control.fetchEdit("/assistant/edit",{method:"POST"});
    const execution=new Headers(calls[0]!.init.headers).get("x-zoe-agent-execution");
    expect(execution).toMatch(/^[a-f0-9-]{36}$/i);
    expect(control.cancel()).toBe(true);
    expect(control.signal.aborted).toBe(true);
    expect(await control.stopAcknowledged()).toBe(true);
    expect(await control.stopNotice()).toContain("Stop acknowledged");
    expect(new Headers(calls[1]!.init.headers).get("x-zoe-agent-stop")).toBe(execution);
    expect(calls[1]!.init.signal?.aborted).toBe(false);
    await expect(control.fetchEdit("/assistant/edit",{method:"POST"})).rejects.toThrow();
    expect(calls).toHaveLength(2);
  }finally{globalThis.fetch=prior;}
});


describe("recovered composer Stop",()=>{
  const id="926fb6c0-4f92-4db2-8672-d0384dcd1f8b";
  const recovered={local:null,applying:false,recoveredState:"running" as const,recoveredId:id,stopRequested:false};
  it("keeps the same action available for a running recovered execution",()=>{
    expect(zoeComposerRequestPhase(recovered)).toBe("generating");
    expect(zoeComposerRequestPhase({...recovered,stopRequested:true})).toBe("stopping");
    expect(zoeComposerRequestPhase({...recovered,recoveredState:"stopping"})).toBe("stopping");
    expect(zoeComposerRequestPhase({...recovered,recoveredState:"idle"})).toBeNull();
    expect(zoeComposerRequestPhase({...recovered,recoveredId:null})).toBeNull();
    expect(zoeComposerRequestPhase({...recovered,local:"saving"})).toBe("saving");
    expect(zoeComposerRequestPhase({...recovered,applying:true})).toBe("saving");
  });
  it("keeps the square busy across a confirmed receipt and unavailable watcher without targeting stale Stop",()=>{
    for(const recoveredState of [undefined,"idle","running","stopping"] as const){
      expect(zoeComposerRequestPhase({...recovered,recoveredState,receiptPending:true})).toBe("reconnecting");
      expect(zoeComposerRequestPhase({...recovered,recoveredState,recoveredId:null,receiptPending:true})).toBe("reconnecting");
    }
    expect(zoeComposerRequestPhase({...recovered,receiptPending:true,local:"stopping"})).toBe("stopping");
    expect(zoeComposerRequestPhase({...recovered,receiptPending:true,applying:true})).toBe("saving");
    expect(zoeComposerRequestPhase({...recovered,receiptPending:false})).toBe("generating");
    expect(zoeComposerRequestPhase({...recovered,receiptPending:false,recoveredState:"idle"})).toBeNull();
  });
  it("uses the owner-scoped Stop endpoint with the recovered id and validates acknowledgement",async()=>{
    const prior=globalThis.fetch;
    const calls:Array<{url:string;init:RequestInit}>=[];
    let state="stopping",status=200;
    globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init:init!});return new Response(JSON.stringify({ok:true,executionState:state}),{status});};
    try{
      const url="/api/build/projects/owned/assistant/edit";
      expect(await requestZoeAgentStop(url,id)).toBe("stopping");
      expect(calls[0]!.url).toBe(url);
      expect(new Headers(calls[0]!.init.headers).get("x-zoe-agent-stop")).toBe(id);
      expect(calls[0]!.init.method).toBe("POST");
      expect(calls[0]!.init.keepalive).toBe(true);
      expect(calls[0]!.init.signal?.aborted).toBe(false);
      state="finished";expect(await requestZoeAgentStop(url,id)).toBe("finished");
      state="unknown";expect(await requestZoeAgentStop(url,id)).toBe("unavailable");
      status=403;state="stopping";expect(await requestZoeAgentStop(url,id)).toBe("unavailable");
      expect(await requestZoeAgentStop(url,"invalid")).toBe("unavailable");
      expect(calls).toHaveLength(4);
    }finally{globalThis.fetch=prior;}
  });
  it("connects recovered execution to the original composer and fences duplicate Stop",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    expect(shell).toContain("requestPhase={composerRequestPhase}");
    expect(shell).toContain("receiptPending:Boolean(pendingWatchHandoff)");
    const composer=readFileSync(new URL("../../components/builder/ZoeBuildPromptComposer.tsx",import.meta.url),"utf8");
    expect(composer).toContain('props.requestPhase === "generating" && Boolean(props.onCancel)');
    expect(composer).toContain('props.requestPhase === "reconnecting" ? "Synchronizing server status…"');
    expect(composer).toContain('aria-busy={requestActive}');
    expect(shell).toContain("onCancel={stopComposerRequest}");
    expect(shell).toContain("promptLocked={Boolean(pendingWatchHandoff)||backgroundActive||");
    expect(shell).toContain('if(assistantRequestPhase==="generating")stopAssistantRequest();');
    expect(shell).toContain("recoveredStopRef.current=request;setRecoveredStop(request);");
    expect(shell).toContain("prior?.projectId===active.projectId&&prior.executionId===active.executionId");
    expect(shell).toContain("if(recoveredStopRef.current!==request)return;");
    expect(shell).toContain('requestZoeAgentStop(`/api/build/projects/${encodeURIComponent(active.projectId)}/assistant/edit`,active.executionId)');
    expect(shell).not.toContain('onClick={()=>void stopBackgroundGeneration()}>Stop');
  });
});
