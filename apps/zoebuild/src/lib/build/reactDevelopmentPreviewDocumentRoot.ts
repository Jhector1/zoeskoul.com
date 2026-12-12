/** Stable, token-free dedicated application origin. */
const DEV_DOCUMENT_ROOT = /^https:\/\/p-[a-z2-7]{2,50}-[a-f0-9]{10}\.[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?\/$/;
const PAGE = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/;

export function isTrustedDevelopmentPreviewRoot(src: unknown): src is string {
  return typeof src === "string" && src.length <= 1700 && DEV_DOCUMENT_ROOT.test(src);
}
export function developmentPreviewDocumentUrl(root: string, page: string): string {
  if (!isTrustedDevelopmentPreviewRoot(root)) throw new Error("Untrusted development preview root");
  if (typeof page !== "string" || !PAGE.test(page) || page.length > 512)
    throw new Error("Untrusted development preview route");
  return new URL(page,root).href;
}
