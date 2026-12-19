import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { runnerPost } from "@zoeskoul/platform-server/server/runnerClient";
import { parseWorkerProgressScope } from "@zoeskoul/build-executor-contracts";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import { readDevelopmentPreviewControlBody,DevelopmentPreviewBodyError } from "@/lib/build/reactPreviewDevelopmentHttp";
import { parseNativePreviewProgress } from "@/lib/build/reactPreviewStartupProgress";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const reply=(body:Record<string,unknown>,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
/** Actor identity is server-derived. Runner additionally matches this exact
 * project, saved revision and attempt; the endpoint reveals no lease data. */
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
  if(!enforceSameOriginPost(req))return reply({ok:false},403);
  try {
    const access=await loadCurrentBuildAccessSnapshot();
    if(!access.userId)return reply({ok:false},401);
    const body=await readDevelopmentPreviewControlBody(req);
    if(Object.keys(body).sort().join(",")!=="requestId,sourceVersion")return reply({ok:false},400);
    const {buildProjectId}=await ctx.params;
    const scope=parseWorkerProgressScope({...body,buildProjectId});
    if(!scope||scope.sourceVersion<1)return reply({ok:false},400);
    const actor=await requireRunnerActorKey(access.userId);
    const result=await runnerPost<{ok:true;percent:unknown}>("/build/previews/development/progress",actor,scope,{signal:req.signal});
    if(result.ok===true&&result.percent===null)return reply({ok:true,percent:null},202);
    const percent=parseNativePreviewProgress(result.percent);
    return result.ok===true&&percent!==null?reply({ok:true,percent}):reply({ok:false},503);
  } catch(error) {
    if(error instanceof DevelopmentPreviewBodyError)return reply({ok:false},error.status);
    // Transport/configuration failures are unavailable observations, not
    // proof that a project or an authenticated attempt does not exist.
    return reply({ok:false},503);
  }
}
