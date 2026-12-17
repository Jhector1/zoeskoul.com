import {isTrustedDevelopmentPreviewRoot} from "./reactDevelopmentPreviewDocumentRoot";

const PROJECT=/^[A-Za-z0-9_-]{1,128}$/;
const PREVIEW=/^preview_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAGE=/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/;
const CHALLENGE=/^dpa1\.[A-Za-z0-9_-]{43}$/;
export function isExternalPreviewRoute(value:unknown):value is string {
 return typeof value==="string"&&value.length<=512&&PAGE.test(value)&&!/^\/_zoebuild(?:_internal)?(?:\/|$)/i.test(value);
}
export function externalPreviewOpenAction(project:string,preview:string):string|undefined {
 if(!PROJECT.test(project)||!PREVIEW.test(preview))return undefined;
 return `/api/build/projects/${encodeURIComponent(project)}/preview/${encodeURIComponent(preview)}/development/open`;
}
export function parseExternalPreviewOpenForm(body:string):{sourceVersion:number;requestedPath:string}|null {
 const form=new URLSearchParams(body);
 if([...form.keys()].sort().join(",")!=="path,sourceVersion")return null;
 const value=form.get("sourceVersion"),requestedPath=form.get("path");
 if(!value||!/^([1-9][0-9]{0,15})$/.test(value)||!Number.isSafeInteger(Number(value))||!isExternalPreviewRoute(requestedPath))return null;
 return {sourceVersion:Number(value),requestedPath};
}
/** The new tab is opened by a same-origin POST. Its fresh one-time challenge
 * is submitted in a body, not a URL, and is never reused from the editor iframe. */
export function externalPreviewAdmissionDocument(input:{documentUrl:string;admissionUrl:string;challengeToken:string;expectedRoot:string;nonce:string}):Response {
 if(!isTrustedDevelopmentPreviewRoot(input.expectedRoot)||input.documentUrl!==input.expectedRoot||
    input.admissionUrl!==new URL("/.well-known/zoebuild/admit",input.expectedRoot).href||
    !CHALLENGE.test(input.challengeToken)||!(/^[a-f0-9]{32}$/.test(input.nonce)))throw Error("EXTERNAL_PREVIEW_ADMISSION_DENIED");
 const origin=new URL(input.expectedRoot).origin;
 // All interpolated values are restricted to the exact origin, path and closed token alphabet above.
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Opening preview · ZoeBuild</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:14px system-ui,sans-serif;color:#344054;background:#fff}main{text-align:center}button{padding:8px 12px;border:1px solid #d0d5dd;border-radius:6px;background:white;cursor:pointer}</style><main><p>Opening preview…</p><form id="admission" method="post" action="${input.admissionUrl}"><input type="hidden" name="challenge" value="${input.challengeToken}"><button type="submit">Continue to preview</button></form></main><script nonce="${input.nonce}">document.getElementById("admission").requestSubmit();</script></html>`;
 return new Response(html,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store, max-age=0","Referrer-Policy":"strict-origin-when-cross-origin","X-Content-Type-Options":"nosniff","Content-Security-Policy":`default-src 'none'; script-src 'nonce-${input.nonce}'; style-src 'unsafe-inline'; form-action ${origin}; frame-ancestors 'none'; base-uri 'none'`}});
}
