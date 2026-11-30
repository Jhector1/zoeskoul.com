import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

function source(relative: string) {
  return readFileSync(path.resolve(process.cwd(), "src", relative), "utf8");
}

describe("TanStack immutable preview source handoff", () => {
  it("converts only the trusted Runner restart signal into a retryable browser code", () => {
    const route = source("app/api/build/projects/[buildProjectId]/preview/[previewId]/sync/route.ts");
    expect(route).toContain("TANSTACK_PREVIEW_RESTART_REQUIRED");
    expect(route).toContain('error.status === 409 && error.message === TANSTACK_PREVIEW_RESTART_REQUIRED');
    expect(route).toContain('code: "BUILD_PREVIEW_RESTART_REQUIRED"');
    expect(route).toContain("requireRunnerActorKey(userId)");
    expect(route).toContain("createOwnedReactPreviewBuildRequest");
  });
  it("uses native source-fenced restart after an approved update rejection",()=>{
    const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
    const browser=readFileSync(new URL("./reactPreviewDevelopmentBrowserSession.ts",import.meta.url),"utf8");
    expect(lifecycle).toContain('error.code==="RESTART_REQUIRED"');
    expect(lifecycle).toContain("session=await input.controller.restart(version)");
    expect(browser).toContain("await admit(sourceVersion,stamp)");
    expect(browser).not.toContain("startingWorkspace");
  });
});
