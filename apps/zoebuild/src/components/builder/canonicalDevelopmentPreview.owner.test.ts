import {existsSync, readFileSync} from "node:fs";
import {describe, expect, it} from "vitest";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
describe("Canonical ZoeBuild preview cutover",()=>{
  it("physically removes the obsolete browser engine and selector",()=>{
    expect(existsSync(new URL("./useReactVitePreview.ts",import.meta.url))).toBe(false);
    const wrapper=read("./useProjectDevelopmentPreview.ts");
    expect(wrapper.match(/useReactDevelopmentPreview\(\{/g)).toHaveLength(1);
    expect(wrapper).not.toContain("NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_EDITOR_ENABLED");
    expect(wrapper).not.toContain("useImmutableReactVitePreview");
    expect(wrapper).toContain("enabled: input.enabled && !preparation.blocked");
  });
  it("uses the same native renderer for loading, ready and error states",()=>{
    const host=read("./PersistentReactPreviewHost.tsx");
    expect(host.match(/<DevelopmentRemoteWebPreview/g)).toHaveLength(1);
    expect(host).not.toContain("<RemoteWebPreview");
    expect(host).not.toContain("isDevelopmentPreviewCandidate");
    expect(read("./DevelopmentRemoteWebPreview.tsx")).toContain('sandbox={DEVELOPMENT_PREVIEW_SANDBOX}');
  });
  it("stops on exhausted recovery and rearms only the native controller on retry",()=>{
    const hook=read("./useReactDevelopmentPreview.ts");
    expect(hook).toContain("Development preview recovery stopped");
    expect(hook).toContain('preview:{src:null,state:"error"');
    expect(hook).toContain("attempted:selectedRef.current.sourceVersion");
    expect(hook).toContain("resetForRetry(input.buildProjectId)");
    expect(hook).toContain("setRetryGeneration(value => value + 1)");
    expect(hook).toContain("if (prior?.lifecycle.snapshot().running) return;");
    expect(hook).not.toContain("fallback:");
  });
});
