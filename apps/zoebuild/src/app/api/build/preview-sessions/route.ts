import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { runnerPost,RunnerHttpError } from "@zoeskoul/platform-server/server/runnerClient";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import { readDevelopmentPreviewControlBody,DevelopmentPreviewBodyError } from "@/lib/build/reactPreviewDevelopmentHttp";
import { response } from "@/lib/build/reactPreviewDevelopmentBrowserBoundary";
import { parseOwnerPreviewCommand,parseRunnerOwnerPreviewUsage } from "@/lib/build/previewOwnerSessions";

export const runtime="nodejs";
export const dynamic="force-dynamic";

export async function POST(req:Request) {
  const requestId=crypto.randomUUID();
  if(!enforceSameOriginPost(req))return response(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
  try{
    const access=await loadCurrentBuildAccessSnapshot();
    if(!access.userId)return response(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    const ownerId=access.userId,command=parseOwnerPreviewCommand(await readDevelopmentPreviewControlBody(req));
    if(!command)return response(requestId,{ok:false,code:"BUILD_PREVIEW_INVALID"},400);
    const actorKey=await requireRunnerActorKey(ownerId);
    const ownerWhere={status:{not:"archived" as const},codeProject:{ownerId,archivedAt:null}};
    if(command.action==="list"){
      const usage=parseRunnerOwnerPreviewUsage(await runnerPost<unknown>("/build/previews/owner-sessions",actorKey,command));
      const projects=await prisma.buildProject.findMany({where:{...ownerWhere,id:{in:usage.sessions.map(session=>session.buildProjectId)}},
        select:{id:true,codeProject:{select:{title:true}}}});
      const titles=new Map(projects.map(project=>[project.id,project.codeProject.title]));
      const sessions=usage.sessions.flatMap(session=>titles.has(session.buildProjectId)?
        [{...session,title:titles.get(session.buildProjectId)!}]:[]);
      return response(requestId,{ok:true,limit:usage.limit,pendingStarts:usage.pendingStarts,otherSessions:usage.otherSessions,
        unavailableSessions:usage.sessions.length-sessions.length,sessions});
    }
    // Browser cannot select an actor or bypass the current DB ownership fence.
    const project=await prisma.buildProject.findFirst({where:{...ownerWhere,id:command.buildProjectId},select:{id:true}});
    if(!project)return response(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    const result=await runnerPost<{ok:boolean}>("/build/previews/owner-sessions",actorKey,command);
    if(result.ok!==true)throw Error("Unconfirmed preview control");
    return response(requestId,{ok:true});
  }catch(error){
    if(error instanceof DevelopmentPreviewBodyError)return response(requestId,{ok:false,code:"BUILD_PREVIEW_INVALID"},error.status);
    if(error instanceof RunnerHttpError&&error.status===404)return response(requestId,{ok:false,code:"BUILD_PREVIEW_NOT_FOUND"},404);
    return response(requestId,{ok:false,code:"BUILD_PREVIEW_CONTROL_UNCONFIRMED"},503);
  }
}
