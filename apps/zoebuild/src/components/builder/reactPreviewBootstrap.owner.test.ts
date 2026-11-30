import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function source(relative: string) {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
}

describe("ZoeBuild TanStack preview dependency preparation", () => {
  it("classifies a registered clean TanStack source as lock-bootstrap-required before Worker build creation", () => {
    const server = source("../../lib/build/reactPreviewServer.ts");

    const classify = server.indexOf("prepareRegisteredBuildArtifactPlan({");
    const bootstrap = server.indexOf(
      'previewPlan.dependencyLock.state === "bootstrap-required"',
    );
    const production = server.indexOf("createRegisteredProductionBuildJob({");

    expect(classify).toBeGreaterThan(-1);
    expect(bootstrap).toBeGreaterThan(classify);
    expect(production).toBeGreaterThan(bootstrap);
    expect(server).toContain('"BUILD_DEPENDENCY_LOCK_INVALID"');
  });

  it("uses one CAS-scoped dependency gate before native admission",()=>{
    const hook=source("./useProjectDevelopmentPreview.ts");
    const preparation=source("./useSharedPreviewDependencyPreparation.ts");
    const shared=source("../../lib/build/sharedPreviewDependencyPreparation.ts");
    const native=source("./useReactDevelopmentPreview.ts");
    const shell=source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(hook).toContain("useSharedPreviewDependencyPreparation(input)");
    expect(hook).toContain("enabled: input.enabled && !preparation.blocked");
    expect(preparation).toContain("blocked && input.allowDependencyBootstrap");
    expect(shared).toContain("/dependency-lock/bootstrap");
    expect(shared).toContain("reconcileExisting:true,baseVersion:input.sourceVersion");
    expect(native).toContain("requestSavedPreviewDependencyPreparation({");
    expect(native).not.toContain("window.location.reload()");
    expect(shell).toContain("allowDependencyBootstrap: !codeDirty");
  });
});
