import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {createZoeApplyProgress,ZOE_APPLY_STAGE_LABELS,type ZoeApplyStage} from "./zoeApplyProgress";

describe("observable targeted apply progress",()=>{
  it("records only the stage actually entered, including a failed stage",()=>{
    let now=0; const timings:unknown[]=[]; const stages:ZoeApplyStage[]=[];
    const progress=createZoeApplyProgress({now:()=>now,onStage:s=>stages.push(s),report:t=>timings.push(t)});
    progress.begin("prepare"); now=20; progress.begin("verify-save"); now=20020;
    progress.finish("failed"); progress.finish("completed"); progress.begin("hydrate");
    expect(stages).toEqual(["prepare","verify-save"]);
    expect(timings).toEqual([{stage:"prepare",outcome:"completed",elapsedMs:20},{stage:"verify-save",outcome:"failed",elapsedMs:20000}]);
  });
  it("isolates telemetry errors and does not claim visual preview completion",()=>{
    let now=0; const stages:ZoeApplyStage[]=[];
    const progress=createZoeApplyProgress({now:()=>now,onStage:s=>stages.push(s),report:()=>{throw Error("logger");}});
    for(const stage of ["prepare","verify-save","hydrate","receipt"] as const){now+=10;progress.begin(stage);}
    expect(()=>progress.finish("completed")).not.toThrow();
    expect(stages).toEqual(["prepare","verify-save","hydrate","receipt"]);
    expect(Object.values(ZOE_APPLY_STAGE_LABELS).join(" ")).not.toMatch(/preview (ready|updated)|build passed/i);
  });
  it("fences duplicate source applies and preserves the verified mutation sequence",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const edit=shell.slice(shell.indexOf("async function applyPendingFileEdit"),shell.indexOf("async function applyPendingPlan"));
    let prior=-1;
    for(const text of ["sourceApplyInFlightRef.current ||","sourceApplyInFlightRef.current = true",'progress.begin("prepare")',"await prepareReviewedSourceApply",'progress.begin("verify-save")','method: "PATCH"','progress.begin("hydrate")',"await refreshAfterSuccessfulApply",'progress.begin("receipt")',"await recordAppliedSourceReceipt","completed = true","progress.finish(","sourceApplyInFlightRef.current = false"]){
      const pos=edit.indexOf(text,prior+1);expect(pos,text).toBeGreaterThan(prior);prior=pos;
    }
    expect(shell).toContain('if (sourceApplyInFlightRef.current || assistantRequestInFlight.current) return;');
    expect(shell).toContain('process.env.NODE_ENV === "development"');
    expect(shell).toContain('ZOE_APPLY_STAGE_LABELS[targetedApplyStage]');
  });
});
