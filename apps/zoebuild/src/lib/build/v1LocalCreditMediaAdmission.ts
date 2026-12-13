import "server-only";
import {resolveBuildAccess} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {readBuilderCapabilityRevision,resolveBuilderCapability} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {requirePrivateMediaProject} from "./privateBuildMediaHttp";
import {MediaGenerationError} from "./zoeMediaGeneration";
import {ReviewedMediaPricingError,hasReviewedMediaPrice} from "./reviewedMediaPricing";
import {ZOE_OPENAI_IMAGE_MODEL} from "./zoeOpenAiImageGeneration";
import {ZOE_GEMINI_VIDEO_MODEL} from "./zoeGeminiVideoGeneration";
import {isAiCreditShortage} from "../billing/creditShortage";
import type {GenerationFundingScope} from "./generationFundingIdentity";
import {readBuilderPaidAccess} from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";

type Env=Readonly<Record<string,string|undefined>>;
type Authorized=Awaited<ReturnType<typeof requirePrivateMediaProject>>;
/** Provider readiness is independent of the deployment host. The authenticated
 * job claim still checks the exact reviewed quote and reserves credits. */
export function localCreditMediaProviderConfigured(kind:"image"|"video",env:Env=process.env,_platform=process.platform):boolean{
  return Boolean((kind==="image"?env.OPENAI_API_KEY:env.GEMINI_API_KEY)?.trim());
}
export async function authorizeLocalCreditMedia(req:Request,projectId:string,kind:"image"|"video"){
  if(!localCreditMediaProviderConfigured(kind))throw new MediaGenerationError("MEDIA_PROVIDER_UNAVAILABLE",503);
  return requirePrivateMediaProject(req,projectId);
}
/** Only server-derived funding identity reaches the canonical job port. The
 * compiled reviewed price registry independently refuses every unapproved quote. */
export async function authorizeLocalCreditMediaStart(authorized:Pick<Authorized,"userId"|"access">,kind:"image"|"video"):Promise<GenerationFundingScope|undefined>{
  const {userId,access}=authorized;
  if (!userId || access.userId !== userId) throw new MediaGenerationError("BUILD_AUTH_REQUIRED",401);
  const model = kind==="image" ? ZOE_OPENAI_IMAGE_MODEL : ZOE_GEMINI_VIDEO_MODEL;
  if (!hasReviewedMediaPrice(kind,model)) throw new MediaGenerationError("MEDIA_BILLING_PRICE_NOT_REVIEWED",503);
  const paid = await readBuilderPaidAccess({client:prisma,userId});
  const {configuration} = await readBuilderCapabilityRevision(prisma);
  if (paid) {
    if (!resolveBuildAccess(access).canEditWithAi ||
        !resolveBuilderCapability({configuration,plan:paid.packageKey,feature:kind,eligible:true,operationReady:true}))
      throw new MediaGenerationError("BUILDER_V1_FEATURE_NOT_INCLUDED",403);
    return undefined;
  }
  if (access.entitlements.length!==0) throw new MediaGenerationError("BUILDER_V1_FEATURE_NOT_INCLUDED",403);
  const month = await readBuilderFreeMonth({client:prisma,userId}).catch(error=>{
    if (error && typeof error==="object" && "code" in error && error.code==="V1_FREE_ELIGIBILITY_REQUIRED")
      throw new MediaGenerationError("V1_FREE_ELIGIBILITY_REQUIRED",403);
    throw error;
  });
  if (month.kind!=="active") throw new MediaGenerationError("V1_FREE_ACTIVATION_REQUIRED",403);
  if (!resolveBuilderCapability({configuration,plan:"free",feature:kind,eligible:true,operationReady:true}))
    throw new MediaGenerationError("BUILDER_V1_FEATURE_NOT_INCLUDED",403);
  return "free_generation";
}
/** Read-only routing hint after project ownership and metered intent admission.
 * The POST route independently verifies DB identity, ownership, funding, exact
 * reviewed price and durable reservation. A denial never selects operator funding. */
export async function creditMediaIntentAvailable(authorized:Pick<Authorized,"userId"|"access">,kind:"image"|"video",platform=process.platform):Promise<boolean>{
  if(!localCreditMediaProviderConfigured(kind,process.env,platform))return false;
  try{await authorizeLocalCreditMediaStart(authorized,kind);
    return hasReviewedMediaPrice(kind,kind==="image"?ZOE_OPENAI_IMAGE_MODEL:ZOE_GEMINI_VIDEO_MODEL);
  }
  catch(error){if(error instanceof MediaGenerationError&&(error.status===403||error.status===404||error.code==="MEDIA_BILLING_PRICE_NOT_REVIEWED"))return false;throw error;}
}
export function creditMediaRouteError(error:unknown):MediaGenerationError|null{
  if(error instanceof ReviewedMediaPricingError)return new MediaGenerationError(error.code,503);
  if(error && typeof error==="object" && "code" in error &&
    (error.code==="MEDIA_RISK_BUDGET_PENDING_REVIEW"||error.code==="MEDIA_RISK_BUDGET_OVERRUN_REVIEW_REQUIRED"))
    return new MediaGenerationError(error.code,409);
  if(isAiCreditShortage(error))return new MediaGenerationError("INSUFFICIENT_CREDITS",402);
  return null;
}
