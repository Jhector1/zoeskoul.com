import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe,expect,it} from "vitest";
const root=resolve(__dirname,"../../../../..");
const read=(path:string)=>readFileSync(resolve(root,path),"utf8");
const ide=read("packages/learner-workspace/src/fullide/FullIDE.tsx");
const app=read("apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/BuildWorkspaceClient.tsx");
describe("ZoeBuild saved source download",()=>{
 it("opts in only through the host and retains existing terminal download authority",()=>{
  expect(ide).toContain("onV6Download={unifiedEditing ? unifiedEditing.download : useV6Explorer ? downloadV6Selection : (downloadSavedSourceSelection||getSavedProjectDownloadWorkspace) ? downloadSavedProjectSelection : undefined}");
  expect(app).toContain("downloadSavedSourceSelection={selection=>{getSavedProjectDownloadWorkspace();requestSavedSourceDownload");
  expect(app).toContain("enableWorkspaceTerminal: false");
 });
 it("uses the acknowledged canonical source rather than the media projection or unsaved editor content",()=>{
  expect(app).toContain("return savedWorkspaceRef.current;");
  expect(app).toContain('sourceVersion < 1 || dirty || saveState.kind === "saving" || saveState.kind === "error"');
  expect(app).toContain("hasUnsavedZoeWorkspaceSource(savedWorkspaceRef.current, latestWorkspaceRef.current,binaryReferences)");
  expect(ide).toContain("if (downloadSavedSourceSelection) { await downloadSavedSourceSelection(selection); return; }");
  expect(ide).toContain("exportWorkspaceEntries(saved.nodes)");
  expect(ide).toContain("entries.length !== saved.nodes.length");
  expect(ide).toContain("saveV6BrowserDownload(prepared)");
 });
});
