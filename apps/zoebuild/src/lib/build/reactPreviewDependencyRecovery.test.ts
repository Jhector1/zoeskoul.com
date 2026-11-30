import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mayAutoRecoverReactPreviewDependencies } from "./reactPreviewDependencyRecovery";

describe("P3B7E5A automatic TanStack dependency recovery", () => {
  it("wires source-version-locked owner resolution into the native preview",()=>{
    const wrapper=readFileSync(new URL("../../components/builder/useProjectDevelopmentPreview.ts",import.meta.url),"utf8");
    const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    const shared=readFileSync(new URL("./sharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    const preparation=readFileSync(new URL("../../components/builder/useSharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
    expect(wrapper).toContain("useSharedPreviewDependencyPreparation(input)");
    expect(native).toContain("requestSavedPreviewDependencyPreparation({");
    expect(preparation).toContain("prepareSharedPreviewDependencies({...selection,isCurrent,");
    expect(shared).toContain("reconcileExisting:true,baseVersion:input.sourceVersion");
    expect(shared).toContain('credentials: "same-origin"');
    expect(shared).toContain("autoRestoreDependencies:input.restoredDependencyPinned");
    expect(shared).toContain("autoPrepareProjectDependencies:!input.restoredDependencyPinned");
    expect(native).toContain("selectedRef.current.savedSourceReady");
    expect(lifecycle).toContain("admissionRecovered.has(attemptedVersion)");
    expect(native).not.toContain("window.location.reload()");
    expect(shared).not.toContain("desiredDependencies:");
  });

  it("automatically prepares an unsealed older project's pinned manifest", () => {
    expect(mayAutoRecoverReactPreviewDependencies({
      status: 409,
      code: "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",
      message: "Project dependencies require owner-approved, versioned resolution.",
    })).toBe(true);
  });

  it("automatically creates the first trusted TanStack lock", () => {
    expect(mayAutoRecoverReactPreviewDependencies({
      status: 409,
      code: "BUILD_DEPENDENCY_LOCK_INVALID",
      message: "TanStack preview requires one-time trusted dependency preparation.",
    })).toBe(true);
  });

  it.each([
    { status: 403, code: "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", message: "Project dependencies require owner-approved, versioned resolution." },
    { status: 429, code: "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", message: "Project dependencies require owner-approved, versioned resolution." },
    { status: 409, code: "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", message: "Project dependencies or lockfile changed after approval." },
    { status: 409, code: "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", message: "Project dependency signature was not issued by ZoeBuild." },
    { status: 409, code: "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", message: "dependencies only permits registry packages with exact pinned versions." },
    { status: 409, code: "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", message: "Workspace cannot override trusted dependency installation settings." },
    { status: 409, code: "BUILD_DEPENDENCY_LOCK_INVALID", message: "ZoeBuild dependency lock pnpm-lock.yaml is empty." },
    { status: 409, code: "BUILD_DEPENDENCY_LOCK_INVALID", message: "React preview requires one-time trusted dependency preparation." },
    { status: 409, code: "BUILD_PREPARATION_INVALID", message: "Invalid source." },
    { status: 409, code: "BUILD_PREVIEW_SOURCE_CONFLICT", message: "Reload source." },
    { status: 502, code: "BUILD_PREVIEW_RUNNER_UNAVAILABLE", message: "Runner unavailable." },
  ])("does not auto-approve invalid, tampered or unrelated responses: $message", input => {
    expect(mayAutoRecoverReactPreviewDependencies(input)).toBe(false);
  });
});
