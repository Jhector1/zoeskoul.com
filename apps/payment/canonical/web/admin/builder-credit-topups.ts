import {requireAdmin} from "@/lib/admin/requireAdmin";
import { requestAuth as auth } from "@/lib/auth/requestAuth";
import {prisma} from "@/lib/prisma";
import {verifyBuilderLivePlatformDatabase} from "@/lib/billing/builderPlatformDatabaseIdentity";
import {appCorsJson,appCorsPreflight,applyAppCorsHeaders,isAppOriginAllowed,isAppMutationOriginAllowed} from "@/lib/http/appCors";
import {readLimitedHandoffJson} from "@/lib/auth/buildHandoffBody";
import {readCreditCatalogRevision,publishCreditCatalog,liveCreditProviderConfigured,discoverCreditOfferOptions,creditReviewStatus,publishCreditReview,confirmCreditReview,creditSalesStatus,publishCreditSales} from "@/lib/billing/zoeBuildAiCreditCatalog.server";
import {REUSABLE_CREDIT_REVIEW_FIELDS,parseCreditReviewDraft,parseCreditOfferDrafts,parseCreditReviewConfirmation,CREDIT_REVIEW_FEE_SUGGESTION} from "@/lib/billing/zoeBuildAiCreditReviewPolicy";
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";
export const runtime="nodejs";
export const dynamic="force-dynamic";
function json(req:Request,data:Record<string,unknown>,status=200){const response=appCorsJson(req,data,{status});response.headers.set("Cache-Control","no-store");return response;}
async function deny(req:Request){if(!isAppOriginAllowed(req))return json(req,{error:"Forbidden"},403);const denied=await requireAdmin(req);return denied?applyAppCorsHeaders(req,denied):null;}
function revisionId(value:unknown):value is string|null{return value===null||typeof value==="string"&&value.length>0&&value.length<=64&&value.trim()===value;}
function exact(body:Record<string,unknown>,keys:string[]){return Object.keys(body).length===keys.length&&keys.every(key=>Object.prototype.hasOwnProperty.call(body,key));}
export function OPTIONS(req:Request){return appCorsPreflight(req);}
export async function GET(req:Request){
  const denied=await deny(req);if(denied)return denied;
  try{
    const publicationAllowed=await verifyBuilderLivePlatformDatabase(prisma);
    if(new URL(req.url).searchParams.get("view")==="prices"){
      if(!publicationAllowed)return json(req,{error:"Platform database identity could not be verified"},403);
      if(!liveCreditProviderConfigured())return json(req,{error:"Payment provider configuration required"},409);
      return json(req,await discoverCreditOfferOptions());
    }
    const sales=publicationAllowed?await creditSalesStatus():{revision:null,infrastructureReady:false,enabled:false};
    return json(req,{sales,active:publicationAllowed?await readCreditCatalogRevision():null,review:publicationAllowed?await creditReviewStatus():{revision:null,ready:false},
      providerConfigured:liveCreditProviderConfigured(),fundingEnabled:sales.enabled,publicationAllowed,
      conversionVersionId:target.conversion.versionId,creditUnitsPerCredit:target.conversion.creditUnitsPerCredit,evidenceFields:REUSABLE_CREDIT_REVIEW_FIELDS,reviewFeeSuggestion:CREDIT_REVIEW_FEE_SUGGESTION,
      economics:{creditValueUsdNano:target.conversion.creditValueUsdNano,markupNumerator:target.conversion.markupNumerator,markupDenominator:target.conversion.markupDenominator,minimumRequiredMarginUsdNano:target.minimumRequiredMarginUsdNano}});
  }catch{return json(req,{error:"Credit catalog unavailable"},503);}
}
export async function POST(req:Request){
  if(!isAppMutationOriginAllowed(req))return json(req,{error:"Forbidden"},403);
  const denied=await deny(req);if(denied)return denied;
  if(req.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return json(req,{error:"JSON required"},415);
  const actor=(await auth())?.user?.id;
  if(typeof actor!=="string"||!actor.trim()||actor.length>160)return json(req,{error:"Authenticated operator required"},403);
  let command:{action:"review";expectedRevisionId:string|null;draft:ReturnType<typeof parseCreditReviewDraft>}
    |{action:"confirm-review";expectedRevisionId:string|null;terms:ReturnType<typeof parseCreditReviewConfirmation>}
    |{action:"set-sales";expectedRevisionId:string|null;expectedCatalogRevisionId:string|null;enabled:boolean}
    |{action:"publish";expectedRevisionId:string|null;expectedReviewRevisionId:string|null;offers:ReturnType<typeof parseCreditOfferDrafts>};
  try{
    const body=await readLimitedHandoffJson(req,65536);
    if(!body||!revisionId(body.expectedRevisionId)||body.confirmed!==true)throw Error();
    if(body.action==="review"&&exact(body,["action","expectedRevisionId","confirmed","draft"])){
      command={action:"review",expectedRevisionId:body.expectedRevisionId,draft:parseCreditReviewDraft(body.draft)};
    }else if(body.action==="confirm-review"&&exact(body,["action","expectedRevisionId","confirmed","terms"])){
      command={action:"confirm-review",expectedRevisionId:body.expectedRevisionId,terms:parseCreditReviewConfirmation(body.terms)};
    }else if(body.action==="set-sales"&&exact(body,["action","expectedRevisionId","expectedCatalogRevisionId","enabled","confirmed"])&&revisionId(body.expectedCatalogRevisionId)&&typeof body.enabled==="boolean"&&(body.enabled?body.expectedCatalogRevisionId!==null:body.expectedCatalogRevisionId===null)){
      command={action:"set-sales",expectedRevisionId:body.expectedRevisionId,expectedCatalogRevisionId:body.expectedCatalogRevisionId,enabled:body.enabled};
    }else if(body.action==="publish"&&exact(body,["action","expectedRevisionId","expectedReviewRevisionId","confirmed","offers"])&&revisionId(body.expectedReviewRevisionId)){
      const offers=parseCreditOfferDrafts(body.offers);
      if(offers.length>0&&body.expectedReviewRevisionId===null)throw Error();
      command={action:"publish",expectedRevisionId:body.expectedRevisionId,expectedReviewRevisionId:body.expectedReviewRevisionId,offers};
    }else throw Error();
  }catch{return json(req,{error:"Invalid credit pricing or review evidence"},400);}
  try{
    if(!await verifyBuilderLivePlatformDatabase(prisma))return json(req,{error:"Platform database identity could not be verified"},403);
    if(command.action==="review")return json(req,{review:{revision:await publishCreditReview({expectedRevisionId:command.expectedRevisionId,actorId:actor,draft:command.draft}),ready:true}});
    if(command.action==="confirm-review")return json(req,{review:{revision:await confirmCreditReview({expectedRevisionId:command.expectedRevisionId,actorId:actor,terms:command.terms}),ready:true}});
    if(command.action==="set-sales"){await publishCreditSales({expectedRevisionId:command.expectedRevisionId,expectedCatalogRevisionId:command.expectedCatalogRevisionId,enabled:command.enabled,actorId:actor});return json(req,{sales:await creditSalesStatus()});}
    return json(req,{active:await publishCreditCatalog({expectedRevisionId:command.expectedRevisionId,expectedReviewRevisionId:command.expectedReviewRevisionId,actorId:actor,offers:command.offers})});
  }catch(e){
    const code=e instanceof Error?e.message:"";
    if(code==="BUILDER_CAPABILITY_REVISION_CONFLICT")return json(req,{error:"Review or catalog changed. Reload before publishing.",code},409);
    if(["AI_CREDIT_SALES_POLICY_INVALID","AI_CREDIT_SALES_CATALOG_CHANGED","AI_CREDIT_SALES_REVIEW_CHANGED","AI_CREDIT_PRICE_REVIEW_FAILED","AI_CREDIT_CATALOG_HISTORY_CONFLICT","AI_CREDIT_PROVIDER_NOT_READY","AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED","AI_CREDIT_REVIEW_REQUIRED","AI_CREDIT_REVIEW_AMOUNT_UNCOVERED","AI_CREDIT_CATALOG_POLICY_INVALID","AI_CREDIT_REVIEW_INVALID"].includes(code))return json(req,{error:"Price, terms, economics or review failed verification",code},409);
    return json(req,{error:"Credit catalog publication unavailable"},503);
  }
}
