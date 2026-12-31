import type {Scope} from "@zoeskoul/ai-client/protocol";
import {durableGenerationBinding} from "./zoeDurableGenerationGrant";

/** Reuse the server-only binding on the execution Request. No header, project
 * body or model-supplied scope may supply the originating account authority. */
export function aiProjectScope(req:Request, userId:string, projectId:string, revision:number,
  capability:"website.edit"|"application.generate"|"chat.respond"|"research.web.search"):Scope {
  const binding=durableGenerationBinding(req);
  if(!binding || binding.scope.userId!==userId || binding.scope.projectId!==projectId ||
     binding.scope.sourceVersion!==revision || binding.grant.expiresAt<=Date.now())
    throw Error("GENERATION_BINDING_INVALID");
  const {sessionHash,expiresAt}=binding.grant;
  return {userId,workspaceId:userId,projectId,revision,sessionHash,expiresAt,capability};
}
