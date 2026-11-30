import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { claimSavedDependencyFollowUp, clearSavedDependencyRecoveryGuards } from "./savedDependencyRecoveryContinuation";

function storage() {
  const entries = new Map<string,string>();
  return {
    getItem: (key:string) => entries.get(key) ?? null,
    setItem: (key:string,value:string) => { entries.set(key,value); },
    removeItem: (key:string) => { entries.delete(key); },
  };
}


describe("V12K12K13 dependency recovery continuation", () => {
  it("allows two bounded follow-ups after completed bootstrap before refusing more", () => {
    const store = storage();
    const key = "zoebuild:dependency-recovery:project-1:34";
    expect(claimSavedDependencyFollowUp(store,key)).toBe("initial");
    store.setItem(key,"completed");
    expect(claimSavedDependencyFollowUp(store,key)).toBe("followup");
    expect(claimSavedDependencyFollowUp(store,key)).toBe("final");
    expect(claimSavedDependencyFollowUp(store,key)).toBe("exhausted");
    clearSavedDependencyRecoveryGuards(store,key);
    expect(claimSavedDependencyFollowUp(store,key)).toBe("initial");
  });
  it("fails closed if a completion marker cannot be read or bound", () => {
    const failed = {getItem:():string|null=>{throw Error("blocked");},
      setItem:()=>{throw Error("blocked");},removeItem:()=>{throw Error("blocked");}};
    expect(claimSavedDependencyFollowUp(failed,"key")).toBe("exhausted");
    clearSavedDependencyRecoveryGuards(failed,"key");
  });
  it("synchronizes a successful new source and preserves existing hard safety gates",()=>{
    const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    const shared=readFileSync(new URL("./sharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
    expect(native).toContain("requestSavedPreviewDependencyPreparation({");
    expect(native).toContain("selectedRef.current.savedSourceReady");
    expect(native).toContain("onDependencyPrepared?.(version)");
    expect(native).not.toContain("window.location.reload()");
    expect(shared).toContain("reconcileExisting:true,baseVersion:input.sourceVersion");
    expect(lifecycle).toContain("admissionRecovered.has(attemptedVersion)");
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    expect(shell).toContain("current?.sourceVersion === attemptedSourceVersion");
    expect(shell).toContain("setHistorySwitch(current => current?.sourceVersion === attemptedSourceVersion");
    expect(shell).toContain("sourceVersion: latest.sourceVersion, restoreError: false");
    expect(shell).toContain("current === attemptedSourceVersion");
  });
  it("keeps history, capacity, and manual editing boundaries",()=>{
    const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
    expect(native).toContain("developmentCapacityFailure(error?.code)");
    expect(lifecycle).toContain("recoveryAttempts<maxRecoveryAttempts");
    expect(native).toContain("selectedRef.current.savedSourceReady");
    expect(native).not.toContain("/source-history");
    expect(native).not.toContain('approveRestoredDependencyRepair: true');
  });
});
