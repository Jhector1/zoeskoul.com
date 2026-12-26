import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {runnerPost} from "@zoeskoul/platform-server/server/runnerClient";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {parseRunnerOwnerPreviewUsage,previewSessionCanStop,type OwnerPreviewCommand} from "./previewOwnerSessions";

/** Owner ID comes only from the authenticated session or bound execution. */
export async function controlOwnedPreviews(ownerId:string,command:OwnerPreviewCommand,dryRun=false){
    if(dryRun&&command.action!=="list")throw Error("PREVIEW_SCOPE_CHANGED");
    const actorKey=await requireRunnerActorKey(ownerId);
    const ownerWhere={status:{not:"archived" as const},codeProject:{ownerId,archivedAt:null}};
    if(command.action==="list"){
      const before=await prisma.platformResourceAccount.findUnique({
        where:{userId_resource:{userId:ownerId,resource:"build_managed_binary_bytes"}},
        select:{previewObservedAt:true},
      });
      const usage=parseRunnerOwnerPreviewUsage(await runnerPost<unknown>("/build/previews/owner-sessions",actorKey,command));
      const projects=await prisma.buildProject.findMany({where:{...ownerWhere,id:{in:usage.sessions.map(session=>session.buildProjectId)}},
        select:{id:true,codeProject:{select:{title:true}}}});
      const titles=new Map(projects.map(project=>[project.id,project.codeProject.title]));
      const sessions=usage.sessions.flatMap(session=>titles.has(session.buildProjectId)?
        [{...session,title:titles.get(session.buildProjectId)!}]:[]);
      // Archived projects stay hidden. Their retained workspace still belongs
      // to this account until the Runner confirms cleanup. Never post a
      // partial inventory when a project has changed hands or disappeared.
      let measured=false;
      if(usage.storage&&(!usage.pendingStarts||usage.storage.pendingBytes>0)){
        const hidden=[...new Set(usage.sessions.filter(s=>!titles.has(s.buildProjectId)).map(s=>s.buildProjectId))];
        if(!hidden.length||await prisma.buildProject.count({where:{id:{in:hidden},codeProject:{ownerId}}})===hidden.length){
          const {reconcileAccountStorage}=await import("@zoeskoul/platform-server/billing/platformResourceLedger");
          measured=dryRun||await reconcileAccountStorage(prisma,ownerId,{preview:usage.storage,
            expectedPreviewAt:before?.previewObservedAt?.getTime()??null});
        }
      }
      return {ok:true as const,limit:usage.limit,pendingStarts:usage.pendingStarts,otherSessions:usage.otherSessions,
        ...(measured?{storageMeasured:true}:{}),unavailableSessions:usage.sessions.length-sessions.length,sessions};
    }
    // Browser cannot select an actor or bypass the current DB ownership fence.
    const project=await prisma.buildProject.findFirst({where:{...ownerWhere,id:command.buildProjectId},select:{id:true}});
    if(!project)return null;
    const result=await runnerPost<{ok:boolean}>("/build/previews/owner-sessions",actorKey,command);
    if(result.ok!==true)throw Error("Unconfirmed preview control");
    return {ok:true as const};
}

// No inferred mutation. Replays address the exact lease seen by the owner,
// never a new preview that happened to replace it for the same project.
export async function explicitPreviewReply(ownerId:string,buildProjectId:string,command:Exclude<OwnerPreviewCommand,{action:"resume"}>){
  if(command.action==="stop"&&command.buildProjectId!==buildProjectId)throw Error("PREVIEW_SCOPE_CHANGED");
  const reply=await controlOwnedPreviews(ownerId,command);
  if(!reply)throw Error("PREVIEW_SCOPE_CHANGED");
  if(!("sessions" in reply)||!reply.sessions)return "The selected preview was stopped and its workspace removed.";
  const items=reply.sessions.filter(s=>s.buildProjectId===buildProjectId);
  const lines=items.map(s=>`- ${s.state} · ${s.storageBytes==null?"storage unavailable":s.storageBytes+" bytes"}`+
      (previewSessionCanStop(s.state)?` · Stop preview ${s.previewId}`:""));
  return [`This project has ${items.length} retained previews. The account execution limit is ${reply.limit}.`,...lines].join("\n");
}
