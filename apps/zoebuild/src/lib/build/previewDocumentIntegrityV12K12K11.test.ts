import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { previewDocumentGatewayUrl, classifyPreviewDocumentHealth } from "./previewDocumentIntegrity";
import { isTrustedDevelopmentPreviewRoot } from "./reactDevelopmentPreviewDocumentRoot";
const root = process.cwd();
const read = (f:string) => readFileSync(path.resolve(root, f), "utf8");
const base = "/api/build/projects/project1/preview/preview_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/content/abcdefghijklmnopqrstuvwxyzABCDEF/";
describe("K11 preview document integrity", () => {
  it("probes the exact browser document gateway, never a raw runner index.html", () => {
    expect(previewDocumentGatewayUrl(base)).toBe(`${base}preview-document?__zb_preview_route=%2F&__zb_preview_revision=0`);
    expect(() => previewDocumentGatewayUrl("https://evil.example/")).toThrow();
    expect(() => previewDocumentGatewayUrl(base + "?foo=1")).toThrow();
  });
  it("never treats a 404, JSON envelope or a redirect as a ready document", () => {
    expect(classifyPreviewDocumentHealth(200,"text/html; charset=utf-8",null)).toBe("ready");
    expect(classifyPreviewDocumentHealth(404,"text/html","runner-root-404")).toBe("expired");
    expect(classifyPreviewDocumentHealth(404,"text/plain","runner-http-404")).toBe("expired");
    expect(classifyPreviewDocumentHealth(200,"application/json",null)).toBe("unavailable");
    expect(classifyPreviewDocumentHealth(302,"text/html",null)).toBe("unavailable");
  });
  it("verifies the runner capability before reporting a ready operation", () => {
    const start = read("src/app/api/build/projects/[buildProjectId]/preview/start/route.ts");
    const status = read("src/app/api/build/projects/[buildProjectId]/preview/operations/[operationId]/route.ts");
    expect(start).toContain("submitTrustedReactPreviewOperationAtRunner");
    // Runner operation status owns the fresh capability HEAD and authoritative
    // failed transition. The web route must not maintain a second liveness
    // state machine or relay a full document during polling.
    expect(status).not.toContain("proxyFetchTrustedReactPreviewAtRunner");
    expect(status).toContain('if (operation.state !== "ready" || !operation.preview)');
    expect(status).toContain("const afterHealth = await requireOwnedReactPreviewProject");
    expect(status).toContain("return json(requestId, {ok:true, operation}, 200)");
    const sourceFence = status.indexOf("const afterHealth = await requireOwnedReactPreviewProject");
    const readyReturn = status.lastIndexOf("return json(requestId, {ok:true, operation}, 200)");
    expect(sourceFence).toBeGreaterThan(status.indexOf('if (operation.state !== "ready" || !operation.preview)'));
    expect(sourceFence).toBeLessThan(readyReturn);
  });
  it("native viewer verifies the exact document and maintains sandbox isolation",()=>{
    const viewer=read("src/components/builder/DevelopmentRemoteWebPreview.tsx");
    const verify=read("src/lib/build/reactDevelopmentPreviewDocumentVerification.ts");
    expect(viewer).toContain('isTrustedDevelopmentPreviewRoot(preview.src,typeof window==="undefined"?undefined:window.location.origin)');
    const dedicated = "https://p-me-ca978112ca.preview.test/";
    expect(isTrustedDevelopmentPreviewRoot(dedicated,"https://build.zoeskoul.com")).toBe(true);
    expect(isTrustedDevelopmentPreviewRoot(dedicated,new URL(dedicated).origin)).toBe(false);
    expect(viewer).toContain("isDevelopmentPreviewDeliveryAck(event,probe)");
    expect(viewer).toContain('source.postMessage({kind:"zoebuild-preview-delivery-probe",nonce},origin)');
    expect(viewer).toContain('sandbox={DEVELOPMENT_PREVIEW_SANDBOX}');
    expect(verify).toContain("event.source===expected.source&&event.origin===expected.origin");
    expect(verify).toContain("event.data.nonce===expected.nonce");
  });
});
