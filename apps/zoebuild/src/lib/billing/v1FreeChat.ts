import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {createOpenAiJsonTransport,calculateAiTextTokenCeiling,parseAiJsonText,type AiPricingVersion} from "@zoeskoul/ai-json";
import {fundBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {providerNanoUsdToCreditUnits,ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET,type AiCreditConversion} from "@zoeskoul/platform-server/ai-credits/math";
import {executeMeteredAiJsonRequest} from "../build/meteredAiJsonExecution";
import {createPrismaAiCreditResultJournal} from "../build/aiCreditResultJournal";
import {ZOEBUILD_PUBLISHED_STANDARD_PRICE_REVIEWS} from "../build/publishedModelPriceReviews";
import {resolveProductionZoeBuildBillingProfile} from "../build/reviewedAiBillingRegistry";
import {PROJECT_TEXT_CANDIDATE} from "../build/projectTextPolicyBounds";
import {inspectZoeProductionSecrets} from "../build/zoeProductionBillingGate";
import {isBuilderV1LocalTestDatabase} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
import {V1_FREE_FAST_MODEL} from "./v1PlanCapabilityPolicy";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const inputCap=4096,outputCap=1024;
export function freeChatOperationKey(userId:string,operationId:string):string {
  if(!userId||!uuid.test(operationId))throw Error("V1_FREE_CHAT_OPERATION_INVALID");
  return `zb:free-chat:${createHash("sha256").update(userId).digest("hex")}:${operationId.toLowerCase()}`;
}
/** Canonical metered Free chat. No tools, projects, media or model selection. */
export async function executeV1FreeChat(input:{client:PrismaClient;userId:string;operationId:string;prompt:string}) {
  if(!input.userId.trim())throw Error("V1_FREE_CHAT_IDENTITY_REQUIRED");
  const idempotencyKey=freeChatOperationKey(input.userId,input.operationId);
  const prompt=input.prompt.trim();
  if(!prompt||Buffer.byteLength(prompt,"utf8")>6000)throw Error("V1_FREE_CHAT_INPUT_INVALID");
  const now=new Date(), model=V1_FREE_FAST_MODEL.model;
  const local=process.platform==="darwin"&&isBuilderV1LocalTestDatabase(process.env)&&(!process.env.LEARNOIR_STRIPE_SECRET_KEY||process.env.LEARNOIR_STRIPE_SECRET_KEY.startsWith("sk_test_"));
  let pricing:AiPricingVersion;
  let conversion:AiCreditConversion=ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion;
  if(!local){
    const policy=resolveProductionZoeBuildBillingProfile(PROJECT_TEXT_CANDIDATE,now);
    if(policy.maxCombinedInputTokens<inputCap||policy.maxOutputTokens<outputCap||policy.pricingCatalog.length!==1)throw Error("V1_FREE_CHAT_PRICE_REVIEW_REQUIRED");
    pricing=policy.pricingCatalog[0]!;
    conversion=policy.conversion;
    inspectZoeProductionSecrets({providerId:"openai",providerKey:process.env.OPENAI_API_KEY,keys:{v1:process.env.ZOEBUILD_AI_RESULT_KEY_V1,v2:process.env.ZOEBUILD_AI_RESULT_KEY_V2,v3:process.env.ZOEBUILD_AI_RESULT_KEY_V3,activeKeyId:process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID}});
  }else{
    const reviews=ZOEBUILD_PUBLISHED_STANDARD_PRICE_REVIEWS.filter(r=>r.provider==="openai"&&r.model===model);
    const review=reviews[0];
    if(reviews.length!==1||!review||review.processingTier!=="default"||review.region!=="global"||!Number.isFinite(Date.parse(review.observedAt))||now.getTime()<Date.parse(review.observedAt)||now.getTime()-Date.parse(review.observedAt)>7*86400000||review.longContextStartsAboveInputTokens<inputCap||review.maximumModelOutputTokens<outputCap)throw Error("V1_FREE_CHAT_PRICE_REVIEW_REQUIRED");
    pricing={id:`v1-free-chat-${review.observedAt.slice(0,10).replace(/-/g,"")}`,provider:"openai",model,effectiveFrom:review.observedAt,currency:"USD",rates:Object.entries(review.rates).map(([category,usdPerMillionTokens])=>({category:category as AiPricingVersion["rates"][number]["category"],usdPerMillionTokens}))};
  }
  const ceiling=calculateAiTextTokenCeiling({provider:"openai",model,catalog:[pricing],occurredAt:now.toISOString(),maxCombinedInputTokens:inputCap,maxBillableOutputTokens:outputCap});
  const maximumUnits=providerNanoUsdToCreditUnits(ceiling.costUsdNano,conversion);
  if(maximumUnits<=0n||maximumUnits>50000n||ceiling.pricingVersionId!==pricing.id)throw Error("V1_FREE_CHAT_BUDGET_INVALID");
  if(!process.env.OPENAI_API_KEY?.trim()||!['v1','v2','v3'].includes(process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID??""))throw Error("V1_FREE_CHAT_PROVIDER_OR_WRITER_REQUIRED");
  const journal=createPrismaAiCreditResultJournal({client:input.client,encryptionKey:process.env.ZOEBUILD_AI_RESULT_KEY_V1,encryptionKeyV2:process.env.ZOEBUILD_AI_RESULT_KEY_V2,encryptionKeyV3:process.env.ZOEBUILD_AI_RESULT_KEY_V3,activeKeyId:process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID as "v1"|"v2"|"v3"});
  let generations=0,counts=0;
  const transport=createOpenAiJsonTransport({model,apiKey:process.env.OPENAI_API_KEY,baseURL:"https://api.openai.com/v1",fetchImpl:async(url,options)=>{
    const endpoint=new URL(url);
    if(endpoint.origin!=="https://api.openai.com"||options?.method!=="POST"||!options.body)throw Error("V1_FREE_CHAT_PROVIDER_ENDPOINT_INVALID");
    const body=JSON.parse(options.body) as Record<string,unknown>;
    if(body.model!==model)throw Error("V1_FREE_CHAT_PROVIDER_MODEL_INVALID");
    if(endpoint.pathname==="/v1/responses/input_tokens"){
      if(++counts>1)throw Error("V1_FREE_CHAT_COUNT_LIMIT");
    }else if(endpoint.pathname==="/v1/responses"){
      if(++generations>1||body.max_output_tokens!==outputCap||body.service_tier!=="default"||body.store!==false||!options.headers?.["X-Client-Request-Id"])throw Error("V1_FREE_CHAT_DISPATCH_LIMIT");
    }else throw Error("V1_FREE_CHAT_PROVIDER_ENDPOINT_INVALID");
    return fetch(url,{...options,signal:AbortSignal.timeout(45000),redirect:"error"});
  }});
  const funding=await fundBuilderFreeMonth({client:input.client,userId:input.userId,now});
  const result=await executeMeteredAiJsonRequest({client:input.client,userId:input.userId,idempotencyKey,fundingScope:"free_chat",transport,request:{system:"You are Zoé, a general-purpose AI chat assistant. Answer the user's question in their language. You have no project access, tools, file access, publishing or generation actions. Never claim to perform those actions. Return the answer as the text field of the JSON object.",user:prompt,schemaName:"ZoeFreeChatAnswer",responseJsonSchema:{type:"object",additionalProperties:false,required:["text"],properties:{text:{type:"string"}}},maxOutputTokens:outputCap},pricingCatalog:[pricing],pricingVersionId:pricing.id,conversion,maximumUnits:maximumUnits.toString(),maxCombinedInputTokens:inputCap,maxBillableOutputTokens:outputCap,occurredAt:now,resultJournal:journal});
  const parsed=parseAiJsonText(result.text) as {text?:unknown}|null;
  if(!parsed||typeof parsed.text!=="string"||!parsed.text.trim())throw Error("V1_FREE_CHAT_RESPONSE_INVALID");
  const lot=await input.client.aiCreditLot.findUniqueOrThrow({where:{id:funding.id}});
  return {text:parsed.text,model,availableUnits:lot.availableUnits.toString(),storageBytes:funding.storageBytes,expiresAt:funding.expiresAt.toISOString()};
}
