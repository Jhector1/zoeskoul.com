import { describe, expect, it } from "vitest";
import type { WorkspaceSyncEntry } from "@zoeskoul/code-contracts";
import { decideTanstackPreviewSync } from "./tanstackPreviewSyncDecision";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = (content: string): WorkspaceSyncEntry =>
  ({kind: "file", path: "src/routes/index.tsx", content});
const saved = [file("saved")];
function decide(overrides: Partial<Parameters<typeof decideTanstackPreviewSync>[0]> = {}) {
  return decideTanstackPreviewSync({
    sessionSourceVersion: 12, selectedSourceVersion: 12,
    sessionEntries: saved, selectedEntries: saved, hasUnsavedChanges: false,
    ...overrides,
  });
}

describe("TanStack immutable preview decision", () => {
  it("keeps only the exact signed saved-source lease", () => {
    expect(decide()).toBe("unchanged");
    expect(decide({selectedSourceVersion: 13})).toBe("restart");
    expect(decide({selectedEntries: [file("changed")]})).toBe("restart");
  });
  it("never uploads unsaved code or restarts a signed lease for a dirty buffer", () => {
    expect(decide({hasUnsavedChanges: true, selectedEntries: [file("unsaved")]})).toBe("hold");
    expect(decide({hasUnsavedChanges: true, selectedSourceVersion: 13})).toBe("hold");
  });
  it("does not serialize workspace data for native start or update",()=>{
    const browser=readFileSync(new URL("./reactPreviewDevelopmentBrowserSession.ts",import.meta.url),"utf8");
    expect(browser).toContain("body: JSON.stringify({ sourceVersion })");
    expect(browser).not.toContain("body: JSON.stringify({ sourceVersion, ...extra })");
    expect(browser).toContain("/development/start");
    expect(browser).toContain("/development/update");
    expect(browser).not.toContain("startingWorkspace");
  });
  it("enables the TanStack browser preview and keeps legacy history gated off", () => {
    const shell = readFileSync(fileURLToPath(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx", import.meta.url)),"utf8");
    expect(shell).toContain('const reactPreviewEnabled =\n    props.project.stackId === "tanstack-start-v1"');
    // Legacy React/Vite UI gating must not be reintroduced to appease a
    // source-string test after the TanStack-only cutover.
    expect(shell).not.toContain('props.project.stackId === "react-vite-v1" ? (');
    expect(shell).toContain('const fullStackPreview: RemoteWebPreviewDescriptor = initialStarterPending');
    expect(shell).toContain("confirmedSourceVersion !== previewSourceVersion");
  });
});
