import "server-only";
import {prisma} from "@/lib/prisma";
import {getStripe} from "@/lib/stripe";
import {verifyBuilderLivePlatformDatabase} from "./builderPlatformDatabaseIdentity";
import {listReviewedLiveCreditPrices,retrieveReviewedLiveCreditPrice} from "./zoeBuildAiCreditLivePrice.server";
import {publishPolicyRevision,type PolicyRevision} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {CREDIT_TOPUP_PRODUCT,parseCreditCatalogPolicy,publicCreditPack,sameCreditPackTerms,type CreditCatalogPolicy} from "./zoeBuildAiCreditCatalogPolicy";
import {approvedZoeBuildCreditPacks,type ApprovedZoeBuildCreditPack,type CreditFundingMode} from "./zoeBuildAiCreditStripeFunding";

export function liveCreditProviderConfigured():boolean{
  return process.env.NODE_ENV==="production"&&/^sk_live_[A-Za-z0-9_]{16,}$/.test(process.env.LEARNOIR_STRIPE_SECRET_KEY??"")&&/^whsec_[A-Za-z0-9_]{12,}$/.test(process.env.STRIPE_WEBHOOK_SECRET??"")&&/^prod_[A-Za-z0-9_]+$/.test(process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID??"");
}
export async function readCreditCatalogRevision():Promise<PolicyRevision<CreditCatalogPolicy>|null>{
  const rows=await prisma.$queryRaw<Array<{id:string;configuration:unknown}>>`SELECT r.id,r.configuration FROM "PlatformCapabilityPolicyHead" h JOIN "PlatformCapabilityPolicyRevision" r ON r.product=h.product AND r.id=h."revisionId" WHERE h.product=${CREDIT_TOPUP_PRODUCT}`;
  if(rows.length===0)return null;
  if(rows.length!==1||!rows[0]?.id)throw Error("AI_CREDIT_CATALOG_HEAD_INVALID");
  return {id:rows[0].id,configuration:parseCreditCatalogPolicy(rows[0].configuration)};
}
/** Retired prices remain valid for settlement. A price ID may never acquire new credit terms. */
export async function historicalCreditPack(priceId:string):Promise<ApprovedZoeBuildCreditPack|null>{
  if(!/^price_[A-Za-z0-9_]{1,150}$/.test(priceId))return null;
  if(!await verifyBuilderLivePlatformDatabase(prisma))throw Error("AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED");
  const rows=await prisma.$queryRaw<Array<{configuration:unknown}>>`SELECT configuration FROM "PlatformCapabilityPolicyRevision" WHERE product=${CREDIT_TOPUP_PRODUCT} AND configuration->'packs' @> ${JSON.stringify([{priceId}])}::jsonb`;
  const packs=rows.flatMap(row=>parseCreditCatalogPolicy(row.configuration).packs.filter(p=>p.priceId===priceId));
  const first=packs[0];if(!first)return null;
  if(packs.some(p=>!sameCreditPackTerms(p,first)))throw Error("AI_CREDIT_CATALOG_HISTORY_CONFLICT");
  return publicCreditPack(first);
}
export async function activeCreditPacks(mode:CreditFundingMode):Promise<readonly ApprovedZoeBuildCreditPack[]>{
  if(mode!=="live")return approvedZoeBuildCreditPacks(mode);
  if(!liveCreditProviderConfigured()||!await verifyBuilderLivePlatformDatabase(prisma))return [];
  return (await readCreditCatalogRevision())?.configuration.packs.map(publicCreditPack)??[];
}
export async function publishCreditCatalog(input:{expectedRevisionId:string|null;actorId:string;configuration:unknown}){
  const configuration=parseCreditCatalogPolicy(input.configuration);
  if(!await verifyBuilderLivePlatformDatabase(prisma))throw Error("AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED");
  if(configuration.packs.length&&!liveCreditProviderConfigured())throw Error("AI_CREDIT_PROVIDER_NOT_READY");
  // Read the exact reviewed head before the history/Stripe checks. The shared
  // CAS transaction rejects a competing publication, including initial creation.
  if((await readCreditCatalogRevision())?.id!==(input.expectedRevisionId??undefined))throw Error("BUILDER_CAPABILITY_REVISION_CONFLICT");
  for(const pack of configuration.packs){
    const historical=await historicalCreditPack(pack.priceId);
    if(historical&&!sameCreditPackTerms(historical,pack))throw Error("AI_CREDIT_CATALOG_HISTORY_CONFLICT");
    const price=await retrieveReviewedLiveCreditPrice(getStripe(),pack.priceId,process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID);
    if(price.unit_amount!==pack.amountUsdMinor)throw Error("AI_CREDIT_PRICE_REVIEW_FAILED");
  }
  return publishPolicyRevision({client:prisma,...input,configuration},CREDIT_TOPUP_PRODUCT,parseCreditCatalogPolicy);
}

/** Admin-only caller must authorize the request; verify platform identity here too. */
export async function discoverLiveCreditPrices(){
  if(!await verifyBuilderLivePlatformDatabase(prisma))throw Error("AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED");
  if(!liveCreditProviderConfigured())throw Error("AI_CREDIT_PROVIDER_NOT_READY");
  return listReviewedLiveCreditPrices(getStripe(),process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID);
}
