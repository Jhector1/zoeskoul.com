import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read=(p:string)=>readFileSync(resolve(__dirname, "../../..",p),"utf8");

describe("ZoeBuild persistent React preview host",()=>{
 const host=read("src/components/builder/PersistentReactPreviewHost.tsx");
 const shell=read("src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
 const client=read("src/app/[locale]/projects/[buildProjectId]/BuildWorkspaceClient.tsx");

 it("owns one RemoteWebPreview with Preview and Code outlets",()=>{
  expect(host.match(/<DevelopmentRemoteWebPreview/g)?.length??0).toBe(1);
  expect(shell).toContain('slotId="project-preview"');
  expect(client).toContain('slotId="code-preview"');
  expect(host).toContain("activeSlotId");
 });

 it("coalesces geometry updates and preserves the iframe when coordinates are unchanged",()=>{
  expect(host).toContain("window.requestAnimationFrame");
  expect(host).toContain("window.cancelAnimationFrame(scheduled)");
  expect(host).toContain("previous.width===next.width&&previous.height===next.height?previous:next");
  expect(host).toContain("measure(); // Initial panel switch is measured before paint.");
 });

 it("parks browser state for the canonical development idle window",()=>{
  expect(host).toContain("HOST_RELEASE_GRACE_MS = ZOEBUILD_PREVIEW_RETENTION.developmentIdleMs");
  expect(host).toContain('"hidden"');
  expect(host).not.toContain("/cancel");
 });

 it("fails closed when the authenticated app shell disables preview persistence",()=>{
  expect(host).toContain("enabled?:boolean");
  expect(host).toContain("if (!enabled) return ()=>undefined;");
  expect(host).toContain("if (!enabled) return;");
  expect(host).toContain("setEntry(null);");
  expect(host).toContain("enabled&&entry?.preview");
 });

  it("registers the native iframe from the trusted renderer, not the shared immutable renderer",()=>{
   const native=read("src/components/builder/DevelopmentRemoteWebPreview.tsx");
   expect(native).toContain('registerDevelopmentHmrDocument(root,documentUrl,frame,admissionNavigation?"admission-post":"src")');
   expect(native).toContain('src={admissionNavigation?undefined:documentUrl}');
   expect(native).toContain("ref={bindFrame}");
   expect(native).toContain('sandbox={DEVELOPMENT_PREVIEW_SANDBOX}');
  });
 it("does not weaken the iframe sandbox",()=>{
  expect(host).not.toContain("allow-same-origin");
 });
});

it("clears retained backdrop on disable, project change or terminal preview error",()=>{
 const host=read("src/components/builder/PersistentReactPreviewHost.tsx");
 expect(host).toContain('entry.preview?.state === "error"');
 expect(host).toContain('lastReadyPreviewRef.current=null;');
 expect(host).toContain('inert={!shown}');
 expect(host).toContain('entry.preview.applicationRuntime==="hydrated"');
 expect(host).toContain('entry.preview.applicationRuntime==="interactive"');
});

 it("uses one shared route input and a connection-derived native status",()=>{
  const native=read("src/components/builder/DevelopmentRemoteWebPreview.tsx");
  const hook=read("src/components/builder/useReactDevelopmentPreview.ts");
  const selector=read("src/components/builder/useProjectDevelopmentPreview.ts");
  expect(native).toContain("<PreviewAddressBar");
  expect(native).not.toContain("<select");
  expect(native).not.toContain('"Document loaded"');
  expect(native).toContain('preview.state === "ready" && delivery === "delivered" && (preview.hmrConnection === "live" || hmrOff) ? "Live"');
  expect(native).toContain('const hmrOff=preview.hmrConnection==="disabled"');
  expect(native).toContain('connectionNotice ? "Reconnecting"');
  expect(native).toContain('const interactionReady=revealReady');
  expect(native).toContain('const revealReady=preview.state==="ready" && delivery==="delivered"');
  expect(hook).toContain("onConnectionState:state=>");
  expect(selector).toContain("useReactDevelopmentPreview({");
  expect(selector).not.toContain("NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_EDITOR_ENABLED");
 });

it("keeps the development iframe source independent from client-side navigation",()=>{
  const native=read("src/components/builder/DevelopmentRemoteWebPreview.tsx");
  expect(native).toContain("developmentPreviewDocumentUrl(root, documentRoute)");
  expect(native).toContain('sendDevelopmentNavigation(root,{action:"navigate",route})');
  expect(native).toContain("subscribeDevelopmentNavigation(root,state=>");
  expect(native).not.toContain("developmentPreviewDocumentUrl(root, page)");
});

 it("centers a blocking blurred overlay and uses one editor-owned save/discard path",()=>{
  const host=read("src/components/builder/PersistentReactPreviewHost.tsx");
  const shell=read("src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
  const client=read("src/app/[locale]/projects/[buildProjectId]/BuildWorkspaceClient.tsx");
  const css=read("src/components/builder/DevelopmentRemoteWebPreview.module.css");
  expect(host).toContain('data-preview-backdrop={previousPreview?"true":"false"}');
  expect(host).toContain('className={revealStyles.updateOverlay}');
  expect(css).toContain('.updateOverlay { position:absolute; inset:0;');
  expect(css).toContain('place-items:center; pointer-events:auto;');
  expect(shell).toContain('!dependencyRecoveryNeedsAttention && !codeDirty');
  expect(client).toContain('createPortal(resolutionPanel,previewResolutionTarget)');
  expect(client).toContain('active={remotePreviewActive&&!resolutionRequired}');
  expect(client).toContain('mediaExplorer.applyApplicationDraft(latestWorkspaceRef.current,savedWorkspaceRef.current)');
  expect(client).toContain('onClick={()=>void saveSource()}');
  expect(client.match(/method: "PATCH"/g)).toHaveLength(1);
  expect(shell).toContain('unsavedSource={codeDirty}');
 });
