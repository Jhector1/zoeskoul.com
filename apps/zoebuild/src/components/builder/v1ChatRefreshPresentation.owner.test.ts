import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const shell = read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
const message = read("../../app/[locale]/projects/[buildProjectId]/ZoeAssistantMessage.tsx");
describe("V1 chat refresh presentation", () => {
  it("does not show a confirmed empty conversation until the scoped snapshot loads", () => {
    expect(shell).toContain("const [chatSnapshotReady,setChatSnapshotReady] = useState(false);");
    expect(shell).toContain("setChatSnapshotReady(false);\n    setChatHasOlder(false);\n    setChatSavedVersion(scope.savedVersion);");
    expect(shell).toContain("reconcileZoeChatTimelinePage(previous,{rows:timeline,hasOlder})");
    expect(shell).toContain("setChatHasOlder(page.hasOlder);\n      setChatSnapshotReady(true);");
    expect(shell).toContain("chatSavedVersion === null || (!chatSnapshotReady && messages.length === 0)");
    expect(shell).toContain('aria-label="Loading conversation" aria-busy="true"');
    expect(shell).toContain("chatHistoryError ? null : <div");
  });
  it("renders the full Markdown immediately when there is no live typing effect", () => {
    expect(message).toContain("content={typing ? message.slice(0, length) : message}");
    expect(message).toContain('data-chat-role="user"');
    expect(message).toContain('data-chat-role="assistant"');
  });
  it("shares a skeleton and uses restrained elevation in the editor", () => {
    expect(read("./DevelopmentRemoteWebPreview.tsx")).toContain('waitingForPreview ? <><strong>Preparing preview…</strong>');
    expect(read("./DevelopmentRemoteWebPreview.tsx")).toContain('role="progressbar" aria-label="Preparing preview"');
    expect(read("./DevelopmentRemoteWebPreview.tsx")).toContain('aria-valuenow={progressPercent}');
    expect(read("./DevelopmentRemoteWebPreview.tsx")).not.toContain('revealStyles.spinner');
    expect(read("./ZoeBuildPromptComposer.module.css")).toMatch(/\.editorComposer \.composerRow\s*\{[^}]*box-shadow: var\(--zb-shadow-raised\)/);
    expect(read("../../app/globals.css")).toContain(".zb-project-chat-loading");
  });
});

it("keeps first-paint workspace and full-height conversation loading in explicit tracks",()=>{
  const css=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShellResize.module.css");
  expect(shell).toContain('data-zoe-layout={!showApplicationPanel?"chat":viewportWidth===0?"pending"');
  expect(shell).toContain('const showApplicationPanel=previewSourceVersion>0||applicationRequested||savedTasks.length>0;');
  expect(shell).toContain('gridTemplateRows: "minmax(0, 1fr)"');
  expect(shell).toContain('useLayoutEffect(() => {\n    const applyFrameSize');
  expect(shell).toContain('Array.from({length:6}');
  expect(css).toContain('grid-column: 3; grid-row: 1;');
  expect(css).toContain('min-height: 100%');
  expect(css).toContain('[data-zoe-layout="compact"] > .grip { display: none; }');
});
it("reveals native preview only after existing ready state and document delivery",()=>{
  const preview=read("./DevelopmentRemoteWebPreview.tsx");
  const css=read("./DevelopmentRemoteWebPreview.module.css");
  expect(preview).toContain('const revealReady=preview.state==="ready" && delivery==="delivered"');
  expect(preview).toContain('const interactionReady=revealReady;');
  expect(preview).not.toContain('interactionReady=revealReady&&(');
  expect(preview).toContain('connectionNotice ? "Reconnecting"');
  expect(preview).toContain('data-preview-revalidating={verifiedOnce?"true":"false"}');
  expect(preview).toContain('data-preview-reveal-ready={revealReady?"true":"false"}');
  expect(preview).toContain('inert={!interactionReady}');
  expect(preview).toContain('aria-hidden={!revealReady}');
  expect(preview).toContain('tabIndex={interactionReady?0:-1}');
  expect(preview).toContain('sandbox={DEVELOPMENT_PREVIEW_SANDBOX}');
  expect(css).toContain('transition: filter 320ms');
  expect(css).toContain('prefers-reduced-motion: reduce');
});
