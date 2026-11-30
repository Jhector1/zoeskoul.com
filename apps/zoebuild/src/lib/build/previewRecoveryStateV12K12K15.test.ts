import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { claimSavedDependencyFollowUp } from "./savedDependencyRecoveryContinuation";
const read = (rel:string) => readFileSync(new URL(rel,import.meta.url),"utf8");

describe("K15 saved preview retry and source conflict", () => {
  it("bounds a single native admission reconciliation for each saved version",()=>{
    const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
    expect(lifecycle).toContain("admissionRecovered.has(attemptedVersion)");
    expect(lifecycle).toContain("admissionRecovered.add(attemptedVersion)");
    expect(lifecycle).toContain('if (outcome === "failed") {fail(error); return;}');
  });
  it("bounds the manual-retry-equivalent without bypassing server package decisions", () => {
    const map=new Map<string,string>();
    const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
    const key="zoebuild:dependency-recovery:example:42";
    expect(claimSavedDependencyFollowUp(storage,key)).toBe("initial");
    storage.setItem(key,"completed");
    expect(claimSavedDependencyFollowUp(storage,key)).toBe("followup");
    expect(claimSavedDependencyFollowUp(storage,key)).toBe("final");
    expect(claimSavedDependencyFollowUp(storage,key)).toBe("exhausted");
    const hook=read("../../components/builder/useReactDevelopmentPreview.ts");
    const shared=read("./sharedPreviewDependencyPreparation.ts");
    expect(shared).toContain("reconcileExisting:true,baseVersion:input.sourceVersion");
    expect(hook).toContain("requestSavedPreviewDependencyPreparation({");
    expect(hook).toContain("selectedRef.current.savedSourceReady");
    expect(hook).toContain('error.code!=="DEPENDENCY_PREPARATION_REQUIRED"');
    expect(hook).not.toContain('approveRestoredDependencyRepair: true');
  });
  it("reports exhausted recovery separately from dependency rejection",()=>{
    const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    const shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(native).toContain("Development preview recovery stopped");
    expect(native).toContain("The saved dependencies could not be prepared safely.");
    expect(native).toContain("developmentFailureRequestId(error.requestId)");
    expect(shell).toContain("<summary>Technical details</summary>");
  });
});
