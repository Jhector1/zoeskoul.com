import {mailActionEnabled} from "./runtimePolicy";
import {execute} from "./commands";
import {headers} from "./session";
import {digest,displayError,need} from "./provider";
import type {Actor} from "./store";
import {db,access} from "./store";
import {projectAuthority} from "@zoeskoul/platform-server/mail/policy";
import {browserActive} from "@zoeskoul/platform-server/auth/browserAuthority";

// Only the server supplies actor and project. Mailbox and contact grants remain
// business-scoped; forms/designs/campaigns use their existing project predicates.
export async function workspaceCommand(actor:Actor,raw:unknown,projectId?:string){
  need(raw && typeof raw==="object" && !Array.isArray(raw));
  const input={...(raw as Record<string,unknown>)};
  need(await browserActive(actor.identity.userId,actor.identity.authority),"MAIL_SESSION_EXPIRED");
  need(mailActionEnabled(input.action),"MAIL_DISABLED");
  if(input.action==="project.enroll"){
    // Only the authenticated embedded workspace supplies the project. This
    // explicit action has no ability to choose an owner, business or grant.
    need(projectId && input.projectId===projectId && input.stamp==="" && Object.keys(input).sort().join(",")==="action,projectId,stamp","MAIL_DENIED");
    await db().$transaction(tx=>access(tx,actor));
    const [row]=await db().$queryRaw<{ok:boolean}[]>`SELECT public.mail_enroll_project(${actor.tenantId},${actor.identity.userId},${actor.identity.authority.epoch}::uuid,${projectId}) AS ok`;
    need(row?.ok===true,"MAIL_DENIED");
    return Response.json({result:{projectId,enrolled:true},stamp:""},{headers});
  }
  if(projectId){
    need(input.projectId===projectId && input.action!=="administration" && input.action!=="assistant.plan","MAIL_DENIED");
    await db().$transaction(async tx=>{
      await access(tx,actor);
      await projectAuthority(tx,actor.tenantId,projectId,actor.identity.userId);
    });
  }
  const stamp=digest(JSON.stringify(projectId?[actor.identity.userId,actor.identity.authority,actor.tenantId,projectId]:[actor.identity.userId,actor.identity.authority,actor.tenantId]));
  need(input.action==="list"||input.stamp===stamp,"MAIL_SESSION_EXPIRED");
  const result=await execute(actor,input);
  if(result && "content" in result && "filename" in result){
    return new Response(new Uint8Array(result.content),{headers:{...headers,"Content-Type":"application/octet-stream","Content-Disposition":'attachment; filename="'+result.filename+'"',"Content-Security-Policy":"sandbox; default-src 'none'"}});
  }
  return Response.json({result,stamp},{headers});
}
export function workspaceError(e:unknown){
  const error=displayError(e);
  return Response.json({error},{headers,status:error==="MAIL_SESSION_EXPIRED"?401:error==="MAIL_DENIED"?403:error==="RATE_LIMIT"||error==="BUSY"?429:error==="MAIL_DISABLED"?503:400});
}
