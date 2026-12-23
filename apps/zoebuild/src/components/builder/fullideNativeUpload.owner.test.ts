import {readFileSync} from "node:fs";
import {describe, expect, it} from "vitest";

const shell = readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx", import.meta.url), "utf8");
const workspace = readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/BuildWorkspaceClient.tsx", import.meta.url), "utf8");
const mediaHook = readFileSync(new URL("./useZoeProjectMediaExplorer.ts", import.meta.url), "utf8");
const fullIde = readFileSync(new URL("../../../../../packages/learner-workspace/src/fullide/FullIDE.tsx", import.meta.url), "utf8");
const explorer = readFileSync(new URL("../../../../../packages/learner-workspace/src/fullide/panes/IdeExplorerPane.tsx", import.meta.url), "utf8");

/** AI4B4D: ZoeBuild reuses, rather than duplicates, the canonical file uploader. */
describe("ZoeBuild canonical FullIDE file and image uploads", () => {
  it("does not mount the redundant project-images uploader in the Zoé top rail", () => {
    expect(shell).not.toContain("import ProjectMediaLibrary");
    expect(shell).not.toContain("<ProjectMediaLibrary");
  });

  it("keeps private media outside Code and retains explicit application import", () => {
    expect(shell).not.toContain("ZOE_MEDIA_OPEN");
    expect(shell).toContain("ZOE_MEDIA_IMPORT");
    expect(workspace).toContain("useZoeProjectMediaExplorer");
    expect(workspace).toContain("externalWorkspace={mediaExplorer.externalWorkspace}");
    expect(workspace).toContain("onWorkspaceChange={mediaExplorer.onWorkspaceChange}");
    expect(mediaHook).not.toContain("projectPrivateMediaIntoFullIDE");
    expect(mediaHook).not.toContain("ZOE_MEDIA_OPEN");
    expect(mediaHook).not.toContain("addEventListener(ZOE_MEDIA_UPDATED");
    expect(mediaHook).toContain("copyPrivatePngIntoApplication");
    expect(mediaHook).toContain("hasRetiredPrivateMediaProjection(workspace)");
    expect(mediaHook).toContain("setOverlay({workspace:next,revision:++revisionRef.current})");
  });
  it("keeps the canonical callback stable across parent renders", () => {
    expect(mediaHook).toContain("canonicalChangeRef.current=onCanonicalWorkspaceChange");
    expect(mediaHook).toContain("[buildProjectId,emitCanonicalChange,sourceWorkspaceRef]");
  });
  it("uses the real FullIDE import controls for files including supported images", () => {
    expect(workspace).toContain("<FullIDE");
    expect(workspace).toContain('servicePreset="workspace"');
    expect(workspace).toContain("showActions: true");
    expect(workspace).toContain("canUseMultiFile: true");
    expect(fullIde).toContain("actions.importExternalFiles(files)");
    expect(explorer).toContain("readBrowserFile(file, file.name, importReadLimits)");
    expect(explorer).toContain("actions.importExternalFiles(imported)");
    expect(explorer).toContain('resolveWorkspaceFileCapability(path)');
  });
});

it("routes Replace through the exact shared explorer node and removes the detached toolbar action",()=>{
 const tree=readFileSync(new URL("../../../../../packages/learner-workspace/src/fullide/ExplorerTree.tsx",import.meta.url),"utf8");
 expect(workspace).not.toContain('label="Replace selected image"');
 expect(workspace).not.toContain('label="Replace selected source file"');
 expect(workspace).toContain('getFileReplacementAction={getFileReplacementAction}');
 expect(tree).toContain('getFileReplacementAction?.(n.id)');
 expect(tree).toContain('label:"Replace",onClick:replaceFile');
 expect(tree).toContain('label:"Download"');
 expect(workspace).toContain('setReplacementNode({nodeId,baseVersion:sourceVersion})');
 expect(workspace).toContain('replacementAllowed(selection.baseVersion)');
});
