import {validPreviewAddress} from "@zoeskoul/learner-workspace/runner/remotePreview";
/** Stable, token-free dedicated application origin. */
const DEV_DOCUMENT_ROOT = /^https:\/\/p-[a-z2-7]{2,50}-[a-f0-9]{10}\.[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?\/$/;

export function isTrustedDevelopmentPreviewRoot(src: unknown, editorOrigin?: string): src is string {
  if(typeof src!=="string"||src.length>1700||!DEV_DOCUMENT_ROOT.test(src))return false;
  // Browser defense in depth: server-side native origin admission remains the
  // authoritative registrable-domain/PSL boundary. Never mount the editor itself.
  try{return editorOrigin===undefined || new URL(src).origin!==editorOrigin;}catch{return false;}
}
export function developmentPreviewDocumentUrl(root: string, page: string): string {
  if (!isTrustedDevelopmentPreviewRoot(root)) throw new Error("Untrusted development preview root");
  if (typeof page !== "string" || !validPreviewAddress(page) || page.length > 512)
    throw new Error("Untrusted development preview route");
  return new URL(page,root).href;
}
