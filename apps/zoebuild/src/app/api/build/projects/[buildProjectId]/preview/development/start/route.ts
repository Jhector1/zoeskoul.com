import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { parseReactPreviewId } from "@/lib/build/reactPreviewServer";
import { readDevelopmentPreviewRevision } from "@/lib/build/reactPreviewDevelopmentHttp";
import { browserError, response } from "@/lib/build/reactPreviewDevelopmentBrowserBoundary";
import { startOwnedReactDevelopmentPreviewFromSavedSource } from
  "@/lib/build/reactPreviewDevelopmentStart";

export const runtime="nodejs";
export const dynamic="force-dynamic";

/** Phase 4E1 experiment. Never returns capability/basePath, and does NOT
 * connect the browser iframe to the mutable lease. No UI calls this yet. */
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string}>}) {
  const attempt=req.headers.get("x-zoe-preview-attempt");
  const validAttempt=attempt!==null&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attempt);
  const requestId=validAttempt&&attempt!==null?attempt:crypto.randomUUID();
  if(!enforceSameOriginPost(req))
    return response(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
  if(attempt!==null&&!validAttempt)return response(requestId,{ok:false,code:"BUILD_PREVIEW_INVALID"},400);
  let stage:"session"|"revision"|"startup"|"response_identity"="session";
  try {
    const access=await loadCurrentBuildAccessSnapshot();
    if(!access.userId) return response(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    stage="revision";
    const sourceVersion=await readDevelopmentPreviewRevision(req);
    const {buildProjectId}=await ctx.params;
    stage="startup";
    const preview=await startOwnedReactDevelopmentPreviewFromSavedSource({
      access,buildProjectId,sourceVersion,requestId,
    });
    // Runner responses are treated as untrusted. Never return a capability
    // token, Docker network location, or arbitrary URL to a browser.
    stage="response_identity";
    const previewId=parseReactPreviewId(preview.previewId);
    if(preview.buildProjectId!==buildProjectId || preview.sourceVersion!==sourceVersion)
      throw new Error("Runner preview identity mismatch.");
    return response(requestId,{ok:true,previewId,sourceVersion});
  } catch(error) {
    const result=browserError(requestId,error);
    if(process.env.NODE_ENV==="development" && stage!=="startup")
      console.info("[ZOE-HMR-START-ROUTE]",JSON.stringify({requestId,stage,status:result.status,success:false}));
    return result;
  }
}
