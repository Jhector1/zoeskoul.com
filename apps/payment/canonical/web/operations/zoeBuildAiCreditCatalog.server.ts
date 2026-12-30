import "server-only";
import {isDeepStrictEqual} from "node:util";
import {randomUUID} from "node:crypto";
import {prisma} from "@/lib/prisma";
import {getStripe} from "@/lib/stripe";
import {verifyBuilderLivePlatformDatabase} from "@/lib/billing/builderPlatformDatabaseIdentity";
import {listReviewedLiveCreditPrices,retrieveReviewedLiveCreditPrice} from "@/lib/billing/zoeBuildAiCreditLivePrice.server";
import {publishPolicyRevision,publishPolicyRevisionInTransaction,readOptionalPolicyRevision,type PolicyRevision} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {CREDIT_TOPUP_PRODUCT,parseCreditCatalogPolicy,publicCreditPack,sameCreditPackTerms,type CreditCatalogPolicy} from "@/lib/billing/zoeBuildAiCreditCatalogPolicy";
import {CREDIT_REVIEW_PRODUCT,parseCreditReviewPolicy,createCreditReviewPolicy,creditReviewReady,creditReviewFeeCeiling,assembleReviewedCreditCatalog,parseCreditOfferDrafts,confirmedCreditReviewDraft,parseCreditReviewConfirmation} from "@/lib/billing/zoeBuildAiCreditReviewPolicy";
import {approvedZoeBuildCreditPacks,type ApprovedZoeBuildCreditPack,type CreditFundingMode} from "@/lib/billing/zoeBuildAiCreditStripeFunding";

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
  if(!creditSalesInfrastructureReady()||!await verifyBuilderLivePlatformDatabase(prisma))return [];
  const [catalog,sales]=await Promise.all([readCreditCatalogRevision(),readCreditSalesRevision()]);
  return catalog&&sales?.configuration.enabled&&sales.configuration.catalogRevisionId===catalog.id?catalog.configuration.packs.map(publicCreditPack):[];
}
export async function readCreditReviewRevision(){
  return readOptionalPolicyRevision(prisma,CREDIT_REVIEW_PRODUCT,parseCreditReviewPolicy);
}
export async function creditReviewStatus(){
  const revision=await readCreditReviewRevision();
  return {revision,ready:!!revision&&creditReviewReady(revision.configuration,process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID,new Date())};
}
export async function publishCreditReview(input:{expectedRevisionId:string|null;actorId:string;draft:unknown}){
  if(!await verifyBuilderLivePlatformDatabase(prisma))throw Error("AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED");
  if(!liveCreditProviderConfigured())throw Error("AI_CREDIT_PROVIDER_NOT_READY");
  const configuration=createCreditReviewPolicy(input.draft,process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID,new Date());
  return publishPolicyRevision({client:prisma,expectedRevisionId:input.expectedRevisionId,actorId:input.actorId,configuration},CREDIT_REVIEW_PRODUCT,parseCreditReviewPolicy);
}
/** Only the authenticated, explicitly confirmed Admin route may call this.
 * The live price list is refreshed and the server records the attestation in
 * the same existing immutable review revision, never a fabricated external ID. */
export async function confirmCreditReview(input:{expectedRevisionId:string|null;actorId:string;terms:unknown}){
  const terms=parseCreditReviewConfirmation(input.terms);
  const prices=await discoverLiveCreditPrices();
  const draft=confirmedCreditReviewDraft(terms,prices,randomUUID());
  return publishCreditReview({expectedRevisionId:input.expectedRevisionId,actorId:input.actorId,draft});
}
export async function publishCreditCatalog(input:{expectedRevisionId:string|null;expectedReviewRevisionId:string|null;actorId:string;offers:unknown}){
  const offers=parseCreditOfferDrafts(input.offers);
  if(!await verifyBuilderLivePlatformDatabase(prisma))throw Error("AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED");
  if(offers.length&&!liveCreditProviderConfigured())throw Error("AI_CREDIT_PROVIDER_NOT_READY");
  if((await readCreditCatalogRevision())?.id!==(input.expectedRevisionId??undefined))throw Error("BUILDER_CAPABILITY_REVISION_CONFLICT");
  for(const pack of offers){
    const historical=await historicalCreditPack(pack.priceId);
    if(historical&&!sameCreditPackTerms(historical,pack))throw Error("AI_CREDIT_CATALOG_HISTORY_CONFLICT");
    const price=await retrieveReviewedLiveCreditPrice(getStripe(),pack.priceId,process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID);
    if(price.unit_amount!==pack.amountUsdMinor)throw Error("AI_CREDIT_PRICE_REVIEW_FAILED");
  }
  // Serialize against replacement of the reusable review head only while
  // publishing; never hold a database transaction across a Stripe request.
  return prisma.$transaction(async tx=>{
    if(offers.length)await tx.$queryRaw`SELECT "revisionId" FROM "PlatformCapabilityPolicyHead" WHERE product=${CREDIT_REVIEW_PRODUCT} FOR SHARE`;
    const review=offers.length?await readOptionalPolicyRevision(tx,CREDIT_REVIEW_PRODUCT,parseCreditReviewPolicy):null;
    if(offers.length&&(!review||review.id!==input.expectedReviewRevisionId))throw Error("AI_CREDIT_REVIEW_REQUIRED");
    const configuration=assembleReviewedCreditCatalog(offers,review,process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID,new Date());
    return publishPolicyRevisionInTransaction({client:tx,expectedRevisionId:input.expectedRevisionId,actorId:input.actorId,configuration},CREDIT_TOPUP_PRODUCT,parseCreditCatalogPolicy);
  });
}
export async function discoverCreditOfferOptions(){
  const prices=await discoverLiveCreditPrices();
  const {revision,ready}=await creditReviewStatus();
  return {reviewRevisionId:ready?revision!.id:null,prices:prices.map(price=>({...price,feeCeilingUsdNano:ready?creditReviewFeeCeiling(revision!.configuration,price.amountUsdMinor):null}))};
}

/** Admin-only caller must authorize the request; verify platform identity here too. */
export async function discoverLiveCreditPrices(){
  if(!await verifyBuilderLivePlatformDatabase(prisma))throw Error("AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED");
  if(!liveCreditProviderConfigured())throw Error("AI_CREDIT_PROVIDER_NOT_READY");
  return listReviewedLiveCreditPrices(getStripe(),process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID);
}

const CREDIT_SALES_PRODUCT="builder_credit_sales" as const;
type CreditSalesPolicy={schemaVersion:1;enabled:boolean;catalogRevisionId:string|null};
export function parseCreditSalesPolicy(value:unknown):CreditSalesPolicy{
  const v=value as Record<string,unknown>|null;
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==3||v.schemaVersion!==1||typeof v.enabled!=="boolean"||
    (v.enabled?typeof v.catalogRevisionId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v.catalogRevisionId):v.catalogRevisionId!==null))throw Error("AI_CREDIT_SALES_POLICY_INVALID");
  return {schemaVersion:1,enabled:v.enabled,catalogRevisionId:v.catalogRevisionId as string|null};
}
function creditSalesInfrastructureReady(){return process.env.ZOEBUILD_AI_CREDIT_FUNDING_MODE==="live"&&liveCreditProviderConfigured();}
function readCreditSalesRevision(){return readOptionalPolicyRevision(prisma,CREDIT_SALES_PRODUCT,parseCreditSalesPolicy);}
export async function creditSalesStatus(){
  const [revision,catalog]=await Promise.all([readCreditSalesRevision(),readCreditCatalogRevision()]);
  const infrastructureReady=creditSalesInfrastructureReady();
  return {revision,infrastructureReady,enabled:infrastructureReady&&!!catalog?.configuration.packs.length&&revision?.configuration.enabled===true&&revision.configuration.catalogRevisionId===catalog.id};
}
export async function publishCreditSales(input:{actorId:string;expectedRevisionId:string|null;expectedCatalogRevisionId:string|null;enabled:boolean}){
  if(!await verifyBuilderLivePlatformDatabase(prisma))throw Error("AI_CREDIT_PLATFORM_DATABASE_NOT_VERIFIED");
  const configuration=parseCreditSalesPolicy({schemaVersion:1,enabled:input.enabled,catalogRevisionId:input.enabled?input.expectedCatalogRevisionId:null});
  if(!input.enabled)return publishPolicyRevision({client:prisma,actorId:input.actorId,expectedRevisionId:input.expectedRevisionId,configuration},CREDIT_SALES_PRODUCT,parseCreditSalesPolicy);
  if(!creditSalesInfrastructureReady())throw Error("AI_CREDIT_PROVIDER_NOT_READY");
  const catalog=await readCreditCatalogRevision();
  if(!catalog?.configuration.packs.length||catalog.id!==input.expectedCatalogRevisionId)throw Error("AI_CREDIT_SALES_CATALOG_CHANGED");
  for(const pack of catalog.configuration.packs){
    const actual=await retrieveReviewedLiveCreditPrice(getStripe(),pack.priceId,process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID);
    if(actual.unit_amount!==pack.amountUsdMinor)throw Error("AI_CREDIT_PRICE_REVIEW_FAILED");
  }
  return prisma.$transaction(async tx=>{
    // Same lock order as catalog publication (review before catalog).
    await tx.$queryRaw`SELECT "revisionId" FROM "PlatformCapabilityPolicyHead" WHERE product=${CREDIT_REVIEW_PRODUCT} FOR SHARE`;
    await tx.$queryRaw`SELECT "revisionId" FROM "PlatformCapabilityPolicyHead" WHERE product=${CREDIT_TOPUP_PRODUCT} FOR SHARE`;
    const review=await readOptionalPolicyRevision(tx,CREDIT_REVIEW_PRODUCT,parseCreditReviewPolicy);
    const active=await readOptionalPolicyRevision(tx,CREDIT_TOPUP_PRODUCT,parseCreditCatalogPolicy);
    if(!active||active.id!==catalog.id)throw Error("AI_CREDIT_SALES_CATALOG_CHANGED");
    const offers=active.configuration.packs.map(({priceId,amountUsdMinor,creditUnits})=>({priceId,amountUsdMinor,creditUnits}));
    const verified=assembleReviewedCreditCatalog(offers,review,process.env.ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID,new Date());
    if(!isDeepStrictEqual(verified,active.configuration))throw Error("AI_CREDIT_SALES_REVIEW_CHANGED");
    return publishPolicyRevisionInTransaction({client:tx,actorId:input.actorId,expectedRevisionId:input.expectedRevisionId,configuration},CREDIT_SALES_PRODUCT,parseCreditSalesPolicy);
  });
}
