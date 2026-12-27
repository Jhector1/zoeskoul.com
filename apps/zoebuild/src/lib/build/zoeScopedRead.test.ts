import {describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
import {createZoeScopedRead} from "./zoeScopedRead";

describe("AI5D2D scope read coalescing",()=>{
  it("shares both pending and prefetched successful reads until consumed",async()=>{
    const reads=createZoeScopedRead<number>();
    const load=vi.fn(async()=>17);
    const first=reads.read("project-a:0:17",load);
    expect(reads.read("project-a:0:17",load)).toBe(first);
    await expect(first).resolves.toBe(17);
    expect(reads.read("project-a:0:17",load)).toBe(first);
    expect(load).toHaveBeenCalledTimes(1);
    reads.release("project-a:0:17",first);
    expect(reads.read("project-a:0:17",load)).not.toBe(first);
  });
  it("separates project, revision and restore epoch",async()=>{
    const reads=createZoeScopedRead<number>();
    const keys=["a:0:17","b:0:17","a:0:18","a:1:17"];
    const promises=keys.map((key,i)=>reads.read(key,async()=>i));
    expect(new Set(promises).size).toBe(4);
    await expect(Promise.all(promises)).resolves.toEqual([0,1,2,3]);
  });
  it("retries after a rejection and never clears a newer read",async()=>{
    const reads=createZoeScopedRead<number>();
    const first=reads.read("a:0:17",async()=>{throw Error("offline");});
    await expect(first).rejects.toThrow("offline");
    const next=reads.read("a:0:17",async()=>18);
    reads.release("a:0:17",first);
    expect(reads.read("a:0:17",async()=>19)).toBe(next);
    await expect(next).resolves.toBe(18);
  });
});

describe("AI5D2D shared editing integration fences",()=>{
  const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
  const host=readFileSync(new URL("../../components/builder/PersistentReactPreviewHost.tsx",import.meta.url),"utf8");
  it("prefetches read-only scope but verifies saved source before hydration and activation",()=>{
    const hydrate=shell.slice(shell.indexOf("async function refreshAfterSuccessfulApply("),shell.indexOf("// Trusted preview preparation is automatic."));
    const sourceRead = hydrate.indexOf("await fetchAuthoritativeAppliedProject(");
    const snapshotRead = hydrate.indexOf("readChatSnapshot(forwardScope,initialEpoch)");
    const scopeRead = hydrate.indexOf("readChatScope(expectedVersion,confirmedSnapshot)");
    expect(snapshotRead).toBeGreaterThan(-1);
    expect(scopeRead).toBeGreaterThan(snapshotRead);
    expect(sourceRead).toBeGreaterThan(scopeRead);
    expect(hydrate).toContain("expectedVersion > initialVersion");
    expect(hydrate).toContain("forwardSnapshot.promise.then(() => forwardScope, () => null)");
    expect(hydrate).toContain("if (forwardSnapshot) chatSnapshotReadRef.current.release(forwardSnapshot.key,forwardSnapshot.promise)");
    const readScope = shell.slice(shell.indexOf("function readChatScope("),shell.indexOf("async function resolveChatScope("));
    expect(readScope.indexOf("if (confirmed?.sourceVersion === expectedSourceVersion) return confirmed;")).toBeLessThan(readScope.indexOf("fetch(sourceHistoryUrl"));
    const readSnapshot = shell.slice(shell.indexOf("function readChatSnapshot("),shell.indexOf("async function ensureChatHistoryLoaded("));
    expect(readSnapshot).toContain("!matchingZoeVersionScope(responseScope,scope)");
    expect(hydrate.indexOf("verifyAppliedZoeSource(latest.workspace, approvedEdits)")).toBeLessThan(hydrate.indexOf("setEditorProject("));
    expect(hydrate.indexOf('throw new Error("APPLIED_EDITOR_BECAME_DIRTY")')).toBeLessThan(hydrate.indexOf("setPreviewWorkspace("));
    expect(hydrate.indexOf("previewSourceTokenRef.current = latest.sourceVersion")).toBeLessThan(hydrate.indexOf("await resolveChatScope(expectedVersion)"));
    expect(hydrate).toContain("chatScopeEpochRef.current += 1");
  });
  it("never promotes the previous frame to the selected revision",()=>{
    // The target can be a working cursor, an observed saved head awaiting
    // adoption, or the authoritative saved revision. Compare against that
    // exact target; displaying the previous frame is not an acknowledgement.
    expect(shell).toContain('const selectedPreview=live?.cursor??pendingSavedHead??previewSourceVersion;');
    expect(shell).toContain('sourceVersion: selectedPreview,');
    expect(shell).toContain('const visibleReactPreview = reactPreview && reactPreview.confirmedSourceVersion !== selectedPreview');
    expect(shell).toContain('warmSavedUpdate ? "syncing" as const : "starting" as const');
    expect(shell).toContain('...reactPreview, src:warmSavedUpdate&&(!!live||isWorkingPreviewCursor(reactPreview.lastVisibleSourceVersion))?reactPreview.src:null');
    expect(shell).toContain('restoredVersionPinned !== previewSourceVersion');
    expect(host).toContain('inert={Boolean(previousPreview)}');
    expect(host).toContain('pointerEvents:previousPreview?"none":"auto"');
    expect(host).toContain('entry.preview.runtimeMode === "native"');
    expect(host).toContain('Previous version shown until confirmed.');
  });
  it("does not admit or prepare an observed saved head before authoritative adoption",()=>{
    const preview=readFileSync(new URL("../../components/builder/useProjectDevelopmentPreview.ts",import.meta.url),"utf8");
    const preparation=readFileSync(new URL("../../components/builder/useSharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    expect(shell).toContain("observedSavedHead?.projectId===props.project.buildProjectId&&observedSavedHead.version>previewSourceVersion");
    expect(shell).toContain("sourceAdoptionPending: pendingSavedHead!==null");
    expect(shell).toContain("thumbnailPaused: pendingSavedHead!==null");
    expect(preview).toContain("savedSourceReady: !input.sourceAdoptionPending&&(working||input.allowDependencyBootstrap)");
    expect(preparation).toContain("const blocked = input.enabled && !input.sourceAdoptionPending && !isWorkingPreviewCursor(input.sourceVersion)");
  });
});
