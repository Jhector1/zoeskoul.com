import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import {controlOwnedPreviews} from "@/lib/build/controlOwnedPreviews";
import { RunnerHttpError } from "@zoeskoul/platform-server/server/runnerClient";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { readDevelopmentPreviewControlBody,DevelopmentPreviewBodyError } from "@/lib/build/reactPreviewDevelopmentHttp";
import { response } from "@/lib/build/reactPreviewDevelopmentBrowserBoundary";
import { parseOwnerPreviewCommand } from "@/lib/build/previewOwnerSessions";

export const runtime="nodejs";
export const dynamic="force-dynamic";

export async function POST(req:Request) {
  const requestId=crypto.randomUUID();
  if(!enforceSameOriginPost(req))return response(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
  try{
    const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
    if(!access.userId)return response(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    const ownerId=access.userId,command=parseOwnerPreviewCommand(await readDevelopmentPreviewControlBody(req));
    if(!command)return response(requestId,{ok:false,code:"BUILD_PREVIEW_INVALID"},400);
    const reply=await controlOwnedPreviews(ownerId,command);
    return reply?response(requestId,reply):response(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
  }catch(error){
    if(error instanceof DevelopmentPreviewBodyError)return response(requestId,{ok:false,code:"BUILD_PREVIEW_INVALID"},error.status);
    if(error instanceof RunnerHttpError&&error.status===404)return response(requestId,{ok:false,code:"BUILD_PREVIEW_NOT_FOUND"},404);
    return response(requestId,{ok:false,code:"BUILD_PREVIEW_CONTROL_UNCONFIRMED"},503);
  }
}
