import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { readDevelopmentPreviewRevision } from "@/lib/build/reactPreviewDevelopmentHttp";
import { browserError, response } from "@/lib/build/reactPreviewDevelopmentBrowserBoundary";
import { updateOwnedReactDevelopmentPreviewFromSavedSource } from
  "@/lib/build/reactPreviewDevelopmentUpdate";

export const runtime="nodejs";
export const dynamic="force-dynamic";

/** DB-authoritative revision only. Application browser authority remains in
 * the stable origin's host-only cookie and is rechecked by the gateway. */
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string;previewId:string}>}) {
  const requestId=crypto.randomUUID();
  if(!enforceSameOriginPost(req))
    return response(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
  const started=performance.now();
  let stage="request";
  let authorityMs=0, updateMs=0;
  let success=false;
  let failureStatus:number|null=null;
  let failureCode:string|null=null;
  let updateStarted:number|null=null;
  try {
    const sourceVersion=await readDevelopmentPreviewRevision(req);
    stage="authority";
    const authorityStarted=performance.now();
    const access=await loadCurrentBuildAccessSnapshot();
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
    return response(requestId,{ok:true,action:result.action,sourceVersion:result.sourceVersion});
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
      stage,success,failureStatus,failureCode,authorityMs:Math.round(authorityMs),updateMs:Math.round(updateMs),
      totalMs:Math.round(performance.now()-started)}));
  }
}
