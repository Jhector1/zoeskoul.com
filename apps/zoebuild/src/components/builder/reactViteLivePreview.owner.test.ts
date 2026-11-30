import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function source(relative: string) {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
}

describe("ZoeBuild isolated full-stack live preview ownership", () => {
  it("uses one controller for Preview mode and the Code dock", () => {
    const shell = source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(shell).toContain("useProjectDevelopmentPreview");
    expect(shell).toContain("<PersistentReactPreviewSlot");
    expect(shell).toContain("remoteWebPreview={fullStackPreview}");
    expect(shell).toContain("confirmedSourceVersion !== previewSourceVersion");
    expect(shell).not.toContain("<WebPreview");
    expect(shell).toContain("preview={fullStackPreview}");
    expect(shell).toContain("remoteWebPreview={fullStackPreview}");
  });

  it("keeps browser code away from private Runner endpoints",()=>{
    const browser=source("../../lib/build/reactPreviewDevelopmentBrowserSession.ts");
    expect(browser).toContain("/api/build/projects/");
    expect(browser).not.toContain("RUNNER_BASE_URL");
    expect(browser).not.toContain("5173");
  });

  it("does not bootstrap a dependency lock over unsaved edits",()=>{
    const hook=source("./useSharedPreviewDependencyPreparation.ts");
    const shell=source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(hook).toContain("blocked && input.allowDependencyBootstrap");
    expect(hook).toContain("Save your changes before preparing dependencies.");
    expect(shell).toContain("allowDependencyBootstrap: !codeDirty");
  });

  it("uses the canonical Build source route", () => {
    const client = source("../../app/[locale]/projects/[buildProjectId]/BuildWorkspaceClient.tsx");
    expect(client).toContain("/api/build/projects/");
    expect(client).not.toContain("`/api/projects/");
  });

  it("uses capability content proxy without weakening the iframe sandbox", () => {
    const content = source("../../app/api/build/projects/[buildProjectId]/preview/[previewId]/content/[capability]/[...path]/route.ts");
    const remote = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../../packages/learner-workspace/src/runner/components/RemoteWebPreview.tsx",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    expect(content).toContain("proxyFetchTrustedReactPreviewAtRunner");
    expect(content).toContain("validCapability");
    expect(content).not.toContain("loadCurrentBuildAccessSnapshot");
    expect(remote).not.toContain("allow-same-origin");
  });
  it("keeps only the same-project prior frame as an inert reference during native recovery",()=>{
    const host=source("./PersistentReactPreviewHost.tsx");
    expect(host).toContain("lastReadyPreviewRef.current?.projectId===entry?.buildProjectId");
    expect(host).toContain("inert={Boolean(previousPreview)}");
    expect(host).toContain('entry.preview?.state === "error"');
  });

  it("uses revision-only native admission and bounded recovery",()=>{
    const browser=source("../../lib/build/reactPreviewDevelopmentBrowserSession.ts");
    const lifecycle=source("../../lib/build/reactPreviewDevelopmentEditorLifecycle.ts");
    expect(browser).toContain("body: JSON.stringify({ sourceVersion, ...extra })");
    expect(browser).not.toContain("startingWorkspace");
    expect(lifecycle).toContain("recoveryAttempts<maxRecoveryAttempts");
    expect(lifecycle).toContain("selectedVersion !== session.sourceVersion");
  });

});
