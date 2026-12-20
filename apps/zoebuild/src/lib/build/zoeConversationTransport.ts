import "server-only";
import {V1_FREE_FAST_MODEL} from "@/lib/billing/v1PlanCapabilityPolicy";
import {requestZoePublicWebSearch} from "./zoePublicWebSearch";
import {createZoeBuildAiJsonTransport} from "./createZoeBuildAiPlanner";

/** Conversation and classification are platform-funded read-only operations.
 * The existing economy route is server-owned for every plan. Action services
 * independently authorize and meter source/media execution. */
export function createZoeConversationTransport(){
  if(!process.env.OPENAI_API_KEY?.trim())throw Error("BUILD_AI_NOT_CONFIGURED");
  return createZoeBuildAiJsonTransport(V1_FREE_FAST_MODEL);
}


// Public search remains inside the authorized free conversation operation.
// Its separate provider request never receives project or conversation evidence.
export function zoePublicWebSearchEnabled(){
  return process.env.ZOEBUILD_LIVE_WEB_SEARCH==="1"&&Boolean(process.env.OPENAI_API_KEY?.trim());
}
export async function searchZoeConversation(query:string,publicResearch=false){
  if(!zoePublicWebSearchEnabled())throw Error("ZOE_WEB_SEARCH_UNAVAILABLE");
  return requestZoePublicWebSearch(query,V1_FREE_FAST_MODEL.model,process.env.OPENAI_API_KEY!,fetch,publicResearch);
}
