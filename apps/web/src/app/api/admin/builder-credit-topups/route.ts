import {requireAdmin} from "@/lib/admin/requireAdmin";
import {auth} from "@/lib/auth";
import {prisma} from "@/lib/prisma";
import {verifyBuilderLivePlatformDatabase} from "@/lib/billing/builderPlatformDatabaseIdentity";
import {appCorsJson,appCorsPreflight,applyAppCorsHeaders,isAppOriginAllowed,isAppMutationOriginAllowed} from "@/lib/http/appCors";
import {readLimitedHandoffJson} from "@/lib/auth/buildHandoffBody";
import {readCreditCatalogRevision,publishCreditCatalog,liveCreditProviderConfigured,discoverLiveCreditPrices} from "@/lib/billing/zoeBuildAiCreditCatalog.server";
import {CREDIT_REVIEW_FIELDS,parseCreditCatalogPolicy} from "@/lib/billing/zoeBuildAiCreditCatalogPolicy";
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";
export const runtime="nodejs";
export const dynamic="force-dynamic";
function json(req:Request,data:Record<string,unknown>,status=200){return appCorsJson(req,data,{status});}
async function deny(req:Request){if(!isAppOriginAllowed(req))return json(req,{error:"Forbidden"},403);const denied=await requireAdmin(req);return denied?applyAppCorsHeaders(req,denied):null;}
export function OPTIONS(req:Request){return appCorsPreflight(req);}
export async function GET(req:Request){const denied=await deny(req);if(denied)return denied;try{const publicationAllowed=await verifyBuilderLivePlatformDatabase(prisma);if(new URL(req.url).searchParams.get("view")==="prices"){if(!publicationAllowed)return json(req,{error:"Platform database identity could not be verified"},403);if(!liveCreditProviderConfigured())return json(req,{error:"Payment provider configuration required"},409);const response=json(req,{prices:await discoverLiveCreditPrices()});response.headers.set("Cache-Control","no-store");return response;}return json(req,{active:publicationAllowed?await readCreditCatalogRevision():null,providerConfigured:liveCreditProviderConfigured(),fundingEnabled:process.env.ZOEBUILD_AI_CREDIT_FUNDING_MODE==="live",publicationAllowed,conversionVersionId:target.conversion.versionId,creditUnitsPerCredit:target.conversion.creditUnitsPerCredit,evidenceFields:CREDIT_REVIEW_FIELDS,economics:{creditValueUsdNano:target.conversion.creditValueUsdNano,markupNumerator:target.conversion.markupNumerator,markupDenominator:target.conversion.markupDenominator,minimumRequiredMarginUsdNano:target.minimumRequiredMarginUsdNano}});}catch{return json(req,{error:"Credit catalog unavailable"},503);}}
export async function POST(req:Request){
  if(!isAppMutationOriginAllowed(req))return json(req,{error:"Forbidden"},403);
  const denied=await deny(req);if(denied)return denied;
  if(req.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return json(req,{error:"JSON required"},415);
  const actor=(await auth())?.user?.id;
  if(typeof actor!=="string"||!actor.trim()||actor.length>160)return json(req,{error:"Authenticated operator required"},403);
  let body:Record<string,unknown>|null;let configuration:ReturnType<typeof parseCreditCatalogPolicy>;
  try{body=await readLimitedHandoffJson(req,65536);if(!body||Object.keys(body).length!==2||!(body.expectedRevisionId===null||typeof body.expectedRevisionId==="string"&&body.expectedRevisionId.length>0&&body.expectedRevisionId.length<=64))throw Error();configuration=parseCreditCatalogPolicy(body.configuration);}catch{return json(req,{error:"Invalid credit pricing or review evidence"},400);}
  try{if(!await verifyBuilderLivePlatformDatabase(prisma))return json(req,{error:"Platform database identity could not be verified"},403);return json(req,{active:await publishCreditCatalog({expectedRevisionId:body!.expectedRevisionId as string|null,actorId:actor,configuration})});}
  catch(e){const code=e instanceof Error?e.message:"";if(code==="BUILDER_CAPABILITY_REVISION_CONFLICT")return json(req,{error:"Catalog changed. Reload before publishing."},409);if(["AI_CREDIT_PRICE_REVIEW_FAILED","AI_CREDIT_CATALOG_HISTORY_CONFLICT","AI_CREDIT_PROVIDER_NOT_READY","AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED"].includes(code))return json(req,{error:"Provider price, historical terms or readiness failed review",code},409);return json(req,{error:"Credit catalog publication unavailable"},503);}
}
