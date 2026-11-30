import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const root=process.cwd();
const read=(relative:string)=>readFileSync(path.resolve(root,"src",relative),"utf8");
describe("K20D preview operation handshake",()=>{
 it("starts in the runner without waiting for the full dependency install",()=>{
   const start=read("app/api/build/projects/[buildProjectId]/preview/start/route.ts");
   expect(start).toContain("submitTrustedReactPreviewOperationAtRunner");
   expect(start).toContain("202");
 });
 it("fences status to authenticated ownership and the current saved source",()=>{
   const status=read("app/api/build/projects/[buildProjectId]/preview/operations/[operationId]/route.ts");
   expect(status).toContain("loadCurrentBuildAccessSnapshot");
   expect(status).toContain("requireOwnedReactPreviewProject");
   expect(status).toContain("afterHealth.sourceVersion !== project.sourceVersion");
   expect(status).not.toContain("proxyFetchTrustedReactPreviewAtRunner");
 });
 it("fences native admission and bounds recovery without polling legacy operations",()=>{
   const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
   const browser=readFileSync(new URL("./reactPreviewDevelopmentBrowserSession.ts",import.meta.url),"utf8");
   expect(lifecycle).toContain("recoveryAttempts<maxRecoveryAttempts");
   expect(lifecycle).toContain("selectedVersion !== session.sourceVersion");
   expect(browser).toContain("assertActive(snapshot)");
   expect(browser).toContain("data.sourceVersion !== sourceVersion");
   expect(browser).not.toContain("preview/operations/");
 });
});
