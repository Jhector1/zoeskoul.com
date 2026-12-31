import type {Scope} from "@zoeskoul/ai-client/protocol";
import {client,remoteTransport} from "@zoeskoul/ai-client/client";
import "server-only";
import {V1_FREE_FAST_MODEL} from "@/lib/billing/v1PlanCapabilityPolicy";

export function createZoeConversationTransport(scope:Scope,signal:AbortSignal){
  const {converse}=client(scope);
  return {generateJsonText:(input:Parameters<typeof converse>[0])=>converse(input,signal)};
}

// Public search remains inside the authorized free conversation operation.
// Its separate provider request never receives project or conversation evidence.
export function zoePublicWebSearchEnabled(){
  return process.env.ZOEBUILD_LIVE_WEB_SEARCH==="1"&&Boolean(process.env.ZOEAI_INTERNAL_URL&&process.env.ZOEAI_BUILD_SECRET);
}
export async function searchZoeConversation(query:string,publicResearch:boolean,scope:Scope,signal:AbortSignal){
  if(!zoePublicWebSearchEnabled())throw Error("ZOE_WEB_SEARCH_UNAVAILABLE");
  return (await remoteTransport("openai",V1_FREE_FAST_MODEL.model,scope,undefined,signal).generateJsonText({system:"",user:query,schemaName:publicResearch?"PublicResearch":"PublicSearch"})).text;
}
