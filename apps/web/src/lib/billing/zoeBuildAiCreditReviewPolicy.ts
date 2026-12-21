import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";
import {CREDIT_REVIEW_FIELDS,parseCreditCatalogPolicy,type CreditCatalogPolicy} from "./zoeBuildAiCreditCatalogPolicy";

export const CREDIT_REVIEW_PRODUCT="builder_credit_review" as const;
type ReviewField=Exclude<typeof CREDIT_REVIEW_FIELDS[number],"stripeLivePrice">;
export const REUSABLE_CREDIT_REVIEW_FIELDS=CREDIT_REVIEW_FIELDS.filter((k):k is ReviewField=>k!=="stripeLivePrice");
export type CreditReviewDraft=Readonly<{
  fixedFeeUsdNano:string;feeRateBps:number;maximumAmountUsdMinor:number;
  evidenceRefs:Readonly<Record<ReviewField,string>>;
}>;
// Suggested standard US card fee envelope, not account-specific verification.
 // The authenticated operator must confirm or amend it before publication.
export const CREDIT_REVIEW_FEE_SUGGESTION=Object.freeze({fixedFeeUsdNano:"300000000",feeRateBps:600});
export type CreditReviewConfirmation=Readonly<{fixedFeeUsdNano:string;feeRateBps:number;expectedMaximumAmountUsdMinor:number}>;
export type CreditReviewPolicy=CreditReviewDraft&Readonly<{
  schemaVersion:1;conversionVersionId:string;stripeProductId:string;reviewedAt:string;expiresAt:string;
}>;
export type CreditOfferDraft=Readonly<{priceId:string;amountUsdMinor:number;creditUnits:string}>;
const REVIEW_TTL_MS=30*24*60*60*1000;
const invalid=():never=>{throw Error("AI_CREDIT_REVIEW_INVALID");};
const exact=(v:unknown,keys:readonly string[]):Record<string,unknown>=>{
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(v,k)))return invalid();
  return v as Record<string,unknown>;
};
const reviewKeys=["fixedFeeUsdNano","feeRateBps","maximumAmountUsdMinor","evidenceRefs"] as const;
const pricePattern=/^price_[A-Za-z0-9_]{1,150}$/;
function instant(v:unknown):number {
  if(typeof v!=="string")return invalid();
  const n=Date.parse(v);if(!Number.isFinite(n)||new Date(n).toISOString()!==v)return invalid();return n;
}
export function parseCreditReviewDraft(value:unknown):CreditReviewDraft{
  const v=exact(value,reviewKeys);
  if(typeof v.fixedFeeUsdNano!=="string"||! /^(0|[1-9][0-9]{0,17})$/.test(v.fixedFeeUsdNano)||
     typeof v.feeRateBps!=="number"||!Number.isSafeInteger(v.feeRateBps)||v.feeRateBps<0||v.feeRateBps>=10000||
     (v.fixedFeeUsdNano==="0"&&v.feeRateBps===0)||
     typeof v.maximumAmountUsdMinor!=="number"||!Number.isSafeInteger(v.maximumAmountUsdMinor)||v.maximumAmountUsdMinor<500||v.maximumAmountUsdMinor>50000)return invalid();
  const refs=exact(v.evidenceRefs,REUSABLE_CREDIT_REVIEW_FIELDS);
  if(REUSABLE_CREDIT_REVIEW_FIELDS.some(k=>typeof refs[k]!=="string"||! /^[A-Za-z0-9][A-Za-z0-9._:/#-]{7,199}$/.test(refs[k] as string))||new Set(Object.values(refs)).size!==REUSABLE_CREDIT_REVIEW_FIELDS.length)return invalid();
  return {fixedFeeUsdNano:v.fixedFeeUsdNano,feeRateBps:v.feeRateBps,maximumAmountUsdMinor:v.maximumAmountUsdMinor,evidenceRefs:refs as CreditReviewDraft["evidenceRefs"]};
}
/** A single explicit operator review, persisted with actor/time by the existing
 * policy writer. References identify attested topics within that immutable
 * record, not external evidence or automated proof of operational readiness. */
export function parseCreditReviewConfirmation(value:unknown):CreditReviewConfirmation{
  const v=exact(value,["fixedFeeUsdNano","feeRateBps","expectedMaximumAmountUsdMinor"]);
  if(typeof v.fixedFeeUsdNano!=="string"||! /^(0|[1-9][0-9]{0,17})$/.test(v.fixedFeeUsdNano)||
     typeof v.feeRateBps!=="number"||!Number.isSafeInteger(v.feeRateBps)||v.feeRateBps<0||v.feeRateBps>=10000||
     (v.fixedFeeUsdNano==="0"&&v.feeRateBps===0)||
     typeof v.expectedMaximumAmountUsdMinor!=="number"||!Number.isSafeInteger(v.expectedMaximumAmountUsdMinor)||v.expectedMaximumAmountUsdMinor<500||v.expectedMaximumAmountUsdMinor>50000)return invalid();
  return {fixedFeeUsdNano:v.fixedFeeUsdNano,feeRateBps:v.feeRateBps,expectedMaximumAmountUsdMinor:v.expectedMaximumAmountUsdMinor};
}
export function confirmedCreditReviewDraft(input:unknown,prices:readonly {amountUsdMinor:number}[],attestationId:string):CreditReviewDraft{
  const terms=parseCreditReviewConfirmation(input);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(attestationId))return invalid();
  if(!prices.length||prices.some(p=>!Number.isSafeInteger(p.amountUsdMinor)||p.amountUsdMinor<500||p.amountUsdMinor>50000))throw Error("AI_CREDIT_PRICE_REVIEW_FAILED");
  const maximumAmountUsdMinor=Math.max(...prices.map(p=>p.amountUsdMinor));
  if(maximumAmountUsdMinor!==terms.expectedMaximumAmountUsdMinor)throw Error("AI_CREDIT_PRICE_REVIEW_FAILED");
  return parseCreditReviewDraft({fixedFeeUsdNano:terms.fixedFeeUsdNano,feeRateBps:terms.feeRateBps,maximumAmountUsdMinor,
    evidenceRefs:Object.fromEntries(REUSABLE_CREDIT_REVIEW_FIELDS.map(key=>[key,`admin-attestation:${attestationId}#${key}`]))});
}
export function parseCreditReviewPolicy(value:unknown):CreditReviewPolicy {
  const v=exact(value,[...reviewKeys,"schemaVersion","conversionVersionId","stripeProductId","reviewedAt","expiresAt"]);
  if(v.schemaVersion!==1||typeof v.conversionVersionId!=="string"||!v.conversionVersionId||typeof v.stripeProductId!=="string"||! /^prod_[A-Za-z0-9_]{1,150}$/.test(v.stripeProductId))return invalid();
  const start=instant(v.reviewedAt),end=instant(v.expiresAt);
  if(end-start!==REVIEW_TTL_MS)return invalid();
  const draft=parseCreditReviewDraft(Object.fromEntries(reviewKeys.map(k=>[k,v[k]])));
  return {...draft,schemaVersion:1,conversionVersionId:v.conversionVersionId,stripeProductId:v.stripeProductId,reviewedAt:v.reviewedAt as string,expiresAt:v.expiresAt as string};
}
export function createCreditReviewPolicy(draft:unknown,productId:string|undefined,now:Date):CreditReviewPolicy {
  return parseCreditReviewPolicy({...parseCreditReviewDraft(draft),schemaVersion:1,conversionVersionId:target.conversion.versionId,stripeProductId:productId,reviewedAt:now.toISOString(),expiresAt:new Date(now.getTime()+REVIEW_TTL_MS).toISOString()});
}
export function creditReviewReady(review:CreditReviewPolicy,productId:string|undefined,now:Date):boolean{
  return review.stripeProductId===productId&&review.conversionVersionId===target.conversion.versionId&&now.getTime()>=instant(review.reviewedAt)&&now.getTime()<instant(review.expiresAt);
}
export function creditReviewFeeCeiling(review:CreditReviewPolicy,amountUsdMinor:number):string|null{
  if(!Number.isSafeInteger(amountUsdMinor)||amountUsdMinor<500||amountUsdMinor>review.maximumAmountUsdMinor)return null;
  const revenue=BigInt(amountUsdMinor)*10000000n;
  const rawFee=BigInt(review.fixedFeeUsdNano)+(revenue*BigInt(review.feeRateBps)+9999n)/10000n;
  // Round up to a whole USD cent, including processor rounding.
  const fee=((rawFee+9999999n)/10000000n)*10000000n;
  return fee>0n&&fee<revenue?fee.toString():null;
}
export function parseCreditOfferDrafts(value:unknown):readonly CreditOfferDraft[]{
  if(!Array.isArray(value)||value.length>16)return invalid();
  const ids=new Set<string>();
  return value.map(raw=>{
    const v=exact(raw,["priceId","amountUsdMinor","creditUnits"]);
    if(typeof v.priceId!=="string"||!pricePattern.test(v.priceId)||ids.has(v.priceId)||typeof v.amountUsdMinor!=="number"||!Number.isSafeInteger(v.amountUsdMinor)||v.amountUsdMinor<500||v.amountUsdMinor>50000||typeof v.creditUnits!=="string"||! /^[1-9][0-9]{0,18}$/.test(v.creditUnits))return invalid();
    ids.add(v.priceId);return {priceId:v.priceId,amountUsdMinor:v.amountUsdMinor,creditUnits:v.creditUnits};
  });
}
/** Only after live price retrieval. The catalog's immutable publication row
 * records the actor/time; review references resolve to actual immutable records. */
export function assembleReviewedCreditCatalog(offers:readonly CreditOfferDraft[],review:{id:string;configuration:CreditReviewPolicy}|null,productId:string|undefined,now:Date):CreditCatalogPolicy{
  if(offers.length===0)return parseCreditCatalogPolicy({schemaVersion:1,conversionVersionId:target.conversion.versionId,packs:[]});
  if(!review||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(review.id)||!creditReviewReady(review.configuration,productId,now))throw Error("AI_CREDIT_REVIEW_REQUIRED");
  return parseCreditCatalogPolicy({schemaVersion:1,conversionVersionId:target.conversion.versionId,packs:offers.map(offer=>{
    const fee=creditReviewFeeCeiling(review.configuration,offer.amountUsdMinor);
    if(!fee)throw Error("AI_CREDIT_REVIEW_AMOUNT_UNCOVERED");
    return {...offer,processorFeeUpperBoundUsdNano:fee,evidenceRefs:{stripeLivePrice:`stripe:${offer.priceId}`,...Object.fromEntries(REUSABLE_CREDIT_REVIEW_FIELDS.map(key=>[key,`policy:${review.id}#${key}`]))}};
  })});
}
