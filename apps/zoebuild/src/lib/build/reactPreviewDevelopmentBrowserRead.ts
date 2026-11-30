import "server-only";
import { RunnerHttpError } from "@zoeskoul/platform-server/server/runnerClient";
import { requireOwnedReactPreviewProject, requireOwnedReactPreviewHead, ReactPreviewRequestError } from "@/lib/build/reactPreviewServer";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import { proxyFetchTrustedReactDevelopmentPreviewAtRunner } from "@/lib/build/reactPreviewRunnerClient";
import { verifyDevelopmentPreviewReadToken, issueDevelopmentPreviewReadToken } from "@/lib/build/reactPreviewDevelopmentReadToken";
import { publicDevelopmentPreviewBasePath, prepareDevelopmentPreviewBrowserResponse } from "@/lib/build/reactPreviewDevelopmentContentPolicy";

import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import {isZoeMediaPreviewPath,parseZoeMediaPreviewReference,hasSavedZoeMediaPreviewReference} from "./zoeMediaPreviewReference";

function enabled():boolean {
  return process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_BROWSER_READ_ENABLED==="true";
}
function key():string {
  const secret=process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_BROWSER_READ_KEY;
  if(!secret)throw new ReactPreviewRequestError("BUILD_PREVIEW_UNAVAILABLE","Preview unavailable.",503);
  return secret;
}

/** Only a freshly authenticated editor session can mint a browser-read grant.
 * It binds to current DB ownership + revision; no internal Runner URL or Vite
 * capability is disclosed. The subsequent GET requires the same DB checks. */
export async function issueOwnedDevelopmentPreviewBrowserRead(input:Readonly<{
  access:Parameters<typeof requireOwnedReactPreviewProject>[0]["access"];
  buildProjectId:string;previewId:string;sourceVersion:number;
}>) {
  if(!enabled())throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  if(!input.access.userId)throw new ReactPreviewRequestError("BUILD_AUTH_REQUIRED","Unauthorized.",401);
  const project=await requireOwnedReactPreviewHead({access:input.access,buildProjectId:input.buildProjectId});
  if(!Number.isSafeInteger(input.sourceVersion) || input.sourceVersion<1 || project.sourceVersion!==input.sourceVersion)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Preview source is stale.",409);
  const durable = process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_DURABLE_GRANT_ENABLED === "true";
  if (durable && process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_READ_ENABLED !== "true")
    throw new ReactPreviewRequestError("BUILD_PREVIEW_UNAVAILABLE","Preview unavailable.",503);
  const identity={userId:input.access.userId,buildProjectId:input.buildProjectId,
    previewId:input.previewId,sourceVersion:input.sourceVersion};
  const token=durable
    ? await (await import("./reactPreviewDevelopmentDurableGrant")).createDurablePreviewGrant(identity)
    : issueDevelopmentPreviewReadToken(identity,key());
  const basePath=publicDevelopmentPreviewBasePath(input.buildProjectId,input.previewId,token);
  return {basePath,documentUrl:basePath};
}

/** Token-bound GET/HEAD. The sandbox iframe has no access to editor cookies,
 * so each asset is checked against current DB ownership/revision and the
 * Runner's independently fenced development lease. */
type BrowserReadInput=Readonly<{
  token:string;buildProjectId:string;previewId:string;path:string;
  method:"GET"|"HEAD";accept:"*/*"|"text/css";range?:string;
}>;

/** Retry only known module/static asset paths, never arbitrary application
 * routes or server-function calls. GET/HEAD resource reads are replayed only
 * for a proven revision transition, not a general Vite or network failure. */
function retryableResource(input:BrowserReadInput):boolean {
  if (!input.token.startsWith("dpg1.") || (input.method!=="GET" && input.method!=="HEAD")) return false;
  const path=input.path.split("?",1)[0];
  // The HTTP route validates public paths, but retry admission is also used
  // by internal callers. Never replay paths containing traversal segments,
  // encoded delimiters or backslashes, even for a proven revision transition.
  if (path.split("/").some(segment => segment === "." || segment === "..") ||
      /[%\\\u0000-\u001f\u007f]/.test(path)) return false;
  return path==="@vite/client" || path==="@react-refresh" ||
    path==="@id/virtual:tanstack-start-dev-client-entry" ||
    (/^(?:src|node_modules)\//.test(path) && /\.(?:[cm]?[jt]sx?|css|scss|json|svg|woff2?|png|jpe?g|webp)$/i.test(path)) ||
    // Public files are served by Vite without the `public/` prefix. Retry
    // only ordinary static resources at known roots, and only for an explicit
    // runner/DB revision transition. Missing files and untrusted 404s are
    // never replayed, nor are application RPCs or arbitrary routes.
    /^(?:images|assets|fonts|static)\/(?:[A-Za-z0-9_.-]+\/){0,8}[A-Za-z0-9_.-]+\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf)$/i.test(path);
}
function isRevisionTransition(error:unknown):boolean {
  return (error instanceof RunnerHttpError && error.status===409 && error.code==="REVISION_TRANSITION") ||
    (error instanceof ReactPreviewRequestError && error.status===409 && error.code==="BUILD_PREVIEW_READ_REVISION_TRANSITION");
}

export async function readOwnedDevelopmentPreviewBrowserContent(input:BrowserReadInput):Promise<Response> {
  // Bounded number of attempts and retry scheduling window, not cancellation
  // of an already in-flight DB or Runner operation. Every attempt starts from
  // full grant and current project ownership validation; no cached authority.
  const deadline=performance.now()+8_000;
  for(let attempt=0;;attempt++) {
    try { return await readDevelopmentPreviewOnce(input); }
    catch(error) {
      if(!retryableResource(input) || !isRevisionTransition(error) || attempt>=9) throw error;
      const delay=Math.min(1000,100*2**attempt);
      if(performance.now()+delay>=deadline) throw error;
      await new Promise<void>(resolve=>setTimeout(resolve,delay));
      if(performance.now()>=deadline) throw error;
    }
  }
}

async function readDevelopmentPreviewOnce(input:BrowserReadInput):Promise<Response> {
  const started=Date.now();
  let stage="feature_gate";
  try {
  if(!enabled())throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  stage="grant_mode";
  const durable = input.token.startsWith("dpg1.");
  if (durable && (process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_DURABLE_GRANT_ENABLED !== "true" ||
      process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_READ_ENABLED !== "true"))
    throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  stage="grant_lookup";
  const grantStore=durable ? await import("./reactPreviewDevelopmentDurableGrant") : null;
  const grant=grantStore ? await grantStore.lookupDurablePreviewGrant(input.token) : null;
  stage="grant_claims";
  const claims=grant ? {userId:grant.userId,buildProjectId:grant.buildProjectId,
    previewId:grant.previewId,sourceVersion:grant.sourceVersionFloor}
    : verifyDevelopmentPreviewReadToken(input.token,key());
  stage="grant_identity";
  if(claims.buildProjectId!==input.buildProjectId || claims.previewId!==input.previewId)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  stage="project_ownership";
  const reservedMedia=isZoeMediaPreviewPath(input.path);
  const readProject = ():Promise<{sourceVersion:number;workspace?:WorkspaceStateV2}> => {
    const args={access:{userId:claims.userId,entitlements:[]},buildProjectId:claims.buildProjectId};
    // Only private variant references require inspecting the saved workspace.
    // Ordinary HTML/JS/CSS/public assets use the same fresh owner/head fence.
    return reservedMedia ? requireOwnedReactPreviewProject(args) : requireOwnedReactPreviewHead(args);
  };
  const project=await readProject();
  // Optional read-only lease grant: its original revision is a lower bound,
  // NEVER permission to read an older source or another preview. A current
  // owner check and exact Runner lease revision check are still required.
  // Off by default; normal revision-bound tokens remain unchanged.
  const liveRead = process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_READ_ENABLED === "true";
  stage="revision_fence";
  const activeRevision = project.sourceVersion;
  if (activeRevision !== claims.sourceVersion &&
      (!liveRead || !Number.isSafeInteger(activeRevision) || activeRevision < claims.sourceVersion))
    throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  stage="grant_preflight";
  if(grantStore) await grantStore.checkDurablePreviewGrant(input.token,{
    userId:claims.userId,buildProjectId:claims.buildProjectId,previewId:claims.previewId,
    sourceVersion:activeRevision,
  });
  const media=reservedMedia?parseZoeMediaPreviewReference(input.path):null;
  if(reservedMedia&&(!media||!durable||!grant||process.env.NODE_ENV!=="development"||
      process.env.ZOEBUILD_MEDIA_PREVIEW_REFERENCES_ENABLED!=="1"||
      process.env.ZOEBUILD_MEDIA_PILOT_OWNER_ID!==claims.userId||
      (!project.workspace||!hasSavedZoeMediaPreviewReference(project.workspace,media))))
    throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  stage="runner_actor";
  const actorKey=await requireRunnerActorKey(claims.userId);
  stage="runner_fetch";
  const result=await proxyFetchTrustedReactDevelopmentPreviewAtRunner({
    actorKey,previewId:claims.previewId,buildProjectId:claims.buildProjectId,
    sourceVersion:activeRevision,path:media?"":input.path,method:media?"HEAD":input.method,accept:media?"*/*":input.accept,
  });
  if(process.env.NODE_ENV==="development" && (input.path==="" || input.path==="/" || result.response.status>=400))
    console.info("[ZOE-PREVIEW-READ]",JSON.stringify({method:input.method,stage:"runner_response",status:result.response.status,authorizationMode:reservedMedia?"saved_media_reference":"head_only",elapsedMs:Date.now()-started}));
  stage="runner_revision";
  if(result.sourceVersion!==activeRevision)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  // A private media read still requires a live, revision-fenced Runner lease.
  // The HEAD probe carries no media bytes and never sends Range to Runner.
  if(media&&result.response.status!==200)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  if(media)stage="private_media_read";
  const mediaResponse=media?await (await import("./zoeMediaPreviewDelivery")).readZoeMediaPreviewVariant({
    userId:claims.userId,buildProjectId:claims.buildProjectId,ref:media,method:input.method,...(input.range===undefined?{}:{range:input.range}),
  }):null;
  // The DB may change while Docker is serving a read; do not return content
  // for a previous or concurrently changed revision. Auth is rechecked too.
  stage="ownership_recheck";
  const after = await readProject();
  if (after.sourceVersion !== activeRevision) {
    if (durable && liveRead && retryableResource(input))
      throw new ReactPreviewRequestError("BUILD_PREVIEW_READ_REVISION_TRANSITION","Preview unavailable.",409);
    throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  }
  // Revocation, expiry or loss of ownership during an in-flight Docker read
  // must not return a successful response.
  stage="grant_recheck";
  if(grantStore) await grantStore.checkDurablePreviewGrant(input.token,{
    userId:claims.userId,buildProjectId:claims.buildProjectId,previewId:claims.previewId,
    sourceVersion:activeRevision,
  });
  if(media&&(!after.workspace||!hasSavedZoeMediaPreviewReference(after.workspace,media)||!mediaResponse))
    throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","Preview unavailable.",404);
  if(mediaResponse)return mediaResponse;
  stage="response_policy";
  const publicBase=publicDevelopmentPreviewBasePath(claims.buildProjectId,claims.previewId,input.token);
  return await prepareDevelopmentPreviewBrowserResponse(result.response,publicBase,input.method,
    durable && process.env.ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED === "true" &&
    process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_HMR_TICKET_ENABLED === "true",activeRevision);
  } catch(error) {
    if(process.env.NODE_ENV==="development") {
      const status=error instanceof ReactPreviewRequestError || error instanceof RunnerHttpError ? error.status : null;
      console.warn("[ZOE-PREVIEW-READ]",JSON.stringify({method:input.method,stage,status,
        ...(isRevisionTransition(error)?{category:"revision_transition"}:{}),elapsedMs:Date.now()-started}));
    }
    throw error;
  }
}
