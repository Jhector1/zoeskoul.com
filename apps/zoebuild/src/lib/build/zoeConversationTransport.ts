import type {Scope} from "@zoeskoul/ai-client/protocol";
import {remoteTransport} from "@zoeskoul/ai-client/client";
import {priceReviewedTextReceipt} from "./meteredAiJsonExecution";
import {conversationRoute} from "./zoeProductionBillingGate";
import {AiJsonIncompleteResponseError,AiJsonResponseRejectedError,assertAiJsonInputEnvelope,type AiJsonRequest,type AiJsonTextResult} from "@zoeskoul/ai-json";
import "server-only";
import {V1_FREE_FAST_MODEL} from "@/lib/billing/v1PlanCapabilityPolicy";

import {createZoeBuildAiJsonTransport} from "./createZoeBuildAiPlanner";

/** Conversation and classification are platform-funded read-only operations.
 * The existing economy route is server-owned for every plan. Action services
 * independently authorize and meter source/media execution. */
export function createZoeConversationTransport(scope:Scope,signal:AbortSignal){
  const {candidate,policy}=conversationRoute();
  const transport=createZoeBuildAiJsonTransport(candidate,scope,signal);
  if (!policy) return transport;
  return {...transport,async generateJsonText(input:AiJsonRequest) {
    if (input.media?.length) throw Error("AI_INPUT_UNPRICED_MEDIA");
    const request={...input,clientRequestId:"zb-"+crypto.randomUUID(),maxOutputTokens:policy.maxOutputTokens,serviceTier:"default" as const};
    assertAiJsonInputEnvelope(request,256*1024);
    if (candidate.provider==="openai") {
      const count=await transport.countInputTokens?.(request);
      if (!count || !Number.isSafeInteger(count) || count<1 || count>policy.maxCombinedInputTokens)
        throw Error("AI_METERING_INPUT_COUNT_FAILED");
    }
    const occurredAt=new Date();
    policy.checkTextAuthorization(occurredAt);
    const record=(output:Pick<AiJsonTextResult,"metadata"|"usage">)=>{
      const priced=priceReviewedTextReceipt({provider:candidate.provider,model:candidate.model,occurredAt,output,
        pricingCatalog:policy.pricingCatalog,pricingVersionId:policy.pricingVersionId,
        maxCombinedInputTokens:policy.maxCombinedInputTokens,maxBillableOutputTokens:policy.maxBillableOutputTokens});
      console.info("[ZoeBuild platform conversation]",{provider:candidate.provider,model:candidate.model,
        price:priced.pricingVersionId,costUsdNano:priced.costUsdNano});
    };
    try {
      const output=await transport.generateJsonText(request);
      record(output);
      return output;
    } catch (error) {
      if (error instanceof AiJsonIncompleteResponseError || error instanceof AiJsonResponseRejectedError) record(error.receipt);
      else console.warn("[ZoeBuild platform conversation]",{provider:candidate.provider,reason:"unconfirmed"});
      throw error;
    }
  }};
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
