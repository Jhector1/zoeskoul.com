import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");

describe("ZoeBuild canonical full-stack preview ownership", () => {
  const client = read("src/app/[locale]/projects/[buildProjectId]/BuildWorkspaceClient.tsx");
  const host = read("src/components/builder/PersistentReactPreviewHost.tsx");
  const runner = read("../runner/src/services/build/tanstackPreviewSharedLifecycle.ts");

  it("uses one browser owner across Preview and Code", () => {
    expect(host.match(/<DevelopmentRemoteWebPreview/g)?.length ?? 0).toBe(1);
    expect(client).toContain('slotId="code-preview"');
    expect(client).toContain("remoteWebPreviewSurface={");
  });
  it("fences saved source updates to the selected version",()=>{
    const lifecycle=read("src/lib/build/reactPreviewDevelopmentEditorLifecycle.ts");
    expect(lifecycle).toContain("selectedVersion !== session.sourceVersion");
    expect(lifecycle).toContain("if (pending === null) publish(session)");
    expect(lifecycle).toContain("input.controller.update(version)");
  });
  it("uses authenticated native saved-source admission",()=>{
    const browser=read("src/lib/build/reactPreviewDevelopmentBrowserSession.ts");
    expect(browser).toContain("/development/start");
    expect(browser).toContain("/development/update");
    expect(browser).toContain('credentials: "same-origin"');
    expect(browser).not.toContain("startingWorkspace");
    expect(runner).toContain("startAdmittedTanstackDevelopmentPreview");
    expect(runner).toContain("sharedPreviewStartCoordinator.run(");
    expect(runner).toContain("await input.authorize(ownerKey,request)");
  });
  it("does not start an older saved source or reuse a different full-stack revision", () => {
    expect(runner).toContain('request.stackId !== "tanstack-start-v1"');
    expect(runner).toContain('request.templateId !== "tanstack-start-v1"');
    expect(runner).toContain("if (prior.sourceVersion > request.sourceVersion)");
    expect(runner).toContain("await closeAfterFreshAuthority(prior.id)");
    expect(runner).toContain("await input.authorize(ownerKey,request)");
  });
});
