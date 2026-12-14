import "server-only";
import {V1_FREE_FAST_MODEL} from "@/lib/billing/v1PlanCapabilityPolicy";
import {createZoeBuildAiJsonTransport} from "./createZoeBuildAiPlanner";

/** Conversation and classification are platform-funded read-only operations.
 * The existing economy route is server-owned for every plan. Action services
 * independently authorize and meter source/media execution. */
export function createZoeConversationTransport(){
  if(!process.env.OPENAI_API_KEY?.trim())throw Error("BUILD_AI_NOT_CONFIGURED");
  return createZoeBuildAiJsonTransport(V1_FREE_FAST_MODEL);
}
