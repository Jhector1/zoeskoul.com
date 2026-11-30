import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { readDevelopmentPreviewUpdate } from "@/lib/build/reactPreviewDevelopmentGrantHttp";
import { confirmReusableOwnedDevelopmentPreviewGrant, renewOwnedDevelopmentPreviewGrant } from "@/lib/build/reactPreviewDevelopmentDurableGrantServer";
import { parseReactPreviewId } from "@/lib/build/reactPreviewServer";
import { browserError, response } from "@/lib/build/reactPreviewDevelopmentBrowserBoundary";
import { updateOwnedReactDevelopmentPreviewFromSavedSource } from
  "@/lib/build/reactPreviewDevelopmentUpdate";

export const runtime="nodejs";
export const dynamic="force-dynamic";

/** DB-authoritative revision, optionally with a durable read grant to renew
 * after the update. No source bytes or mutation capability accepted. */
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string;previewId:string}>}) {
  const requestId=crypto.randomUUID();
  if(process.env.ZOEBUILD_DEVELOPMENT_PREVIEW_WEB_ENABLED!=="true")
    return response(requestId,{ok:false,code:"BUILD_PREVIEW_NOT_FOUND"},404);
  if(!enforceSameOriginPost(req))
    return response(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
  const started=performance.now();
  let stage="request";
  let authorityMs=0, updateMs=0, renewalMs=0;
  let success=false;
  let grantOutcome:"not-requested"|"unconfirmed"|"reused"|"renewed"="not-requested";
  let failureStatus:number|null=null;
  let failureCode:string|null=null;
  let updateStarted:number|null=null;
  try {
    const {sourceVersion,grantToken}=await readDevelopmentPreviewUpdate(req);
    // A combined renewal must use the same authoritative session boundary
    // as the standalone renewal route, not merely cached editor access.
    stage="authority";
    const authorityStarted=performance.now();
    const access=grantToken
      ? await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true})
      : await loadCurrentBuildAccessSnapshot();
    authorityMs=performance.now()-authorityStarted;
    if(!access.userId) return response(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    const {buildProjectId,previewId}=await ctx.params;
    stage="update";
    updateStarted=performance.now();
    const result=await updateOwnedReactDevelopmentPreviewFromSavedSource({
      access,buildProjectId,previewId,sourceVersion,
    });
    updateMs=performance.now()-updateStarted;
    success=true;
    if (!grantToken) return response(requestId,{ok:true,action:result.action,sourceVersion:result.sourceVersion});
    // The mutation has already been acknowledged. A failed post-write grant
    // renewal MUST NOT become a retryable update error. The browser fences
    // its document and reconciles via the existing authenticated read lane.
    grantOutcome="unconfirmed";
    stage="grant-renewal";
    const renewalStarted=performance.now();
    let grantRenewed=false;
    let grantReused=false;
    if (result.action === "updated" && result.sourceVersion === sourceVersion) {
      try {
        const renewalAccess=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
        if (renewalAccess.userId !== access.userId) throw new Error("Preview session changed.");
        const grantInput={access:renewalAccess,buildProjectId,
          previewId:parseReactPreviewId(previewId),sourceVersion,token:grantToken};
        // Only the updated browser understands the distinct reuse receipt.
        // Local development pilot; older clients and production keep renewal.
        if (process.env.NODE_ENV === "development" && req.headers.get("X-Zoe-Grant-Reuse") === "1") {
          try {
            await confirmReusableOwnedDevelopmentPreviewGrant(grantInput);
            grantReused=true;
            grantOutcome="reused";
            stage="grant-reuse";
          } catch { /* Near expiry or unconfirmed: use the existing full renewal path. */ }
        }
        if (!grantReused) {
          await renewOwnedDevelopmentPreviewGrant(grantInput);
          grantRenewed=true;
          grantOutcome="renewed";
        }
      } catch { /* No token, private error or false readiness escapes. */ }
    }
    renewalMs=performance.now()-renewalStarted;
    return response(requestId,{ok:true,action:result.action,sourceVersion:result.sourceVersion,grantRenewed,
      ...(grantReused?{grantReused:true}:{})});
  } catch(error) {
    if (stage === "update" && updateStarted !== null) updateMs=performance.now()-updateStarted;
    const failure=browserError(requestId,error);
    if (process.env.NODE_ENV === "development") {
      failureStatus=failure.status;
      // Log only our public, normalized error categories; never raw Runner
      // messages, request bodies, project IDs, grants or URLs.
      const payload=await failure.clone().json().catch(()=>null);
      const code=payload?.code;
      if (["BUILD_PREVIEW_RESTART_REQUIRED","BUILD_PREVIEW_SOURCE_CONFLICT","BUILD_PREVIEW_UPDATE_RETRYABLE",
        "BUILD_PREVIEW_NOT_FOUND","BUILD_PREVIEW_UNAVAILABLE","BUILD_PREVIEW_INVALID","BUILD_AUTH_REQUIRED",
        "BUILD_FORBIDDEN"].includes(code)) failureCode=code;
    }
    return failure;
  }
  finally {
    if(process.env.NODE_ENV==="development") console.info("[ZOE-HMR-ROUTE]",JSON.stringify({
      stage,success,grantOutcome,failureStatus,failureCode,authorityMs:Math.round(authorityMs),updateMs:Math.round(updateMs),
      renewalMs:Math.round(renewalMs),totalMs:Math.round(performance.now()-started)}));
  }
}
