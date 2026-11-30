import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const shell = readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx", import.meta.url), "utf8");
const hook = readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts", import.meta.url), "utf8");

describe("K20D2A in-page restored preview handoff wiring", () => {
  it("retains strict ordinary conflict fencing and gates equal CAS on successful bootstrap", () => {
    expect(shell).toContain("mayHydratePreparedDependencySource(");
    expect(shell).toContain("onSourceConflict: reconcileStalePreview");
    expect(shell).toContain("onDependencyPrepared: (version) => reconcileStalePreview(version, true)");
  });
  it("refreshes exact-lock snapshots without browser reload or a new save",()=>{
    const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
    expect(hook).toContain('onDependencyPrepared?.(version) ? "prepared" : "failed"');
    expect(hook).not.toContain("window.location.reload()");
    expect(lifecycle).toContain("admissionRecovered.has(attemptedVersion)");
    expect(lifecycle).toContain("pending=attemptedVersion");
  });
});
