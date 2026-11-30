import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { needsDependencyRecoveryAssistance } from "./historyDependencyReview";
import { mayAutoRecoverReactPreviewDependencies } from "./reactPreviewDependencyRecovery";
const read = (path:string) => readFileSync(new URL(path,import.meta.url),"utf8");

describe("V12K12K8 automatic historical preview",()=>{
  it("attempts safe recovery for the precise legacy approvals but never bypasses invalid signatures",()=>{
    expect(mayAutoRecoverReactPreviewDependencies({status:409,code:"BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",message:"Project dependencies require owner-approved, versioned resolution."})).toBe(true);
    expect(mayAutoRecoverReactPreviewDependencies({status:409,code:"BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",message:"Project dependency signature was not issued by ZoeBuild."})).toBe(false);
  });
  it("never relabels network failures, rate limits, or compilers as dependency approval",()=>{
    for (const message of ["Runner unavailable","React build failed","Service busy","Source changed"])
      expect(needsDependencyRecoveryAssistance("error",message)).toBe(false);
    expect(needsDependencyRecoveryAssistance("starting","Project dependencies require owner-approved, versioned resolution.")).toBe(false);
  });
  it("restored source is automatically prepared without an extra saved history entry",()=>{
    const wrapper=readFileSync(new URL("../../components/builder/useProjectDevelopmentPreview.ts",import.meta.url),"utf8");
    const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    const preparation=readFileSync(new URL("../../components/builder/useSharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    const shared=readFileSync(new URL("./sharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    const route=read("../../app/api/build/projects/[buildProjectId]/dependency-lock/bootstrap/route.ts");
    expect(wrapper).toContain("useSharedPreviewDependencyPreparation(input)");
    expect(preparation).toContain("prepareSharedPreviewDependencies({...selection,isCurrent,");
    expect(shared).toContain("autoRestoreDependencies:input.restoredDependencyPinned");
    expect(shared).toContain("reconcileExisting:true,baseVersion:input.sourceVersion");
    expect(native).toContain("onDependencyPrepared?.(version)");
    expect(native).not.toContain("window.location.reload()");
    expect(route).toContain("adoptRestoredReactDependencyLock(prisma");
    expect(route).toContain("createPrismaBuildProjectSourceWriter(prisma, {createRevision:false})");
    expect(route).toContain("expectedSourceVersion: baseVersion");
  });
  it("keeps security gates while hiding technical approval controls",()=>{
    const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    const preparation=readFileSync(new URL("../../components/builder/useSharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    const shared=readFileSync(new URL("./sharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    const shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(shell).not.toContain("Approve and prepare dependencies");
    expect(shell).not.toContain("Review saved package.json");
    expect(shell).toContain('data-testid="zoebuild-dependency-recovery-help"');
    expect(shell).toContain("Its files are unchanged.");
    expect(preparation).toContain("blocked && input.allowDependencyBootstrap");
    expect(shared).toContain("reconcileExisting:true,baseVersion:input.sourceVersion");
    expect(native).toContain("requestSavedPreviewDependencyPreparation({");
    expect(native).toContain("selectedRef.current.savedSourceReady");
  });
});
