import type {PrismaClient} from "@zoeskoul/db";
import {positiveInteger,ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET} from "../ai-credits/creditMath";
import {BUILDER_PACKAGE_KEYS,parseBuilderPackageDrafts,reviewBuilderPackageDrafts,type BuilderPackageKey,type ProviderRecurringPrice} from "./platformBuilderPlans";
import {BUILDER_FREE_STORAGE_BYTES} from "./platformBuilderFreePolicy";
import type {PlatformPriceRecord} from "./productCatalog";
import {readPolicyRevision,listPolicyHistory,publishPolicyRevision,type PolicyRevision} from "./platformCapabilityPolicy";

/** Active Free credit policy and editable paid offer proposals. A proposal is
 * never a saleable price: verified Stripe prices must be reviewed and bound by
 * the existing catalog authority. Free storage is applied by the existing
 * resource ledger at the next monthly grant; old revisions remain readable. */
export type BuilderCommercialPolicy=Readonly<{
  schemaVersion:1;
  freeMonthlyCredits:string;
  freeNativeStorageBytes?:string;
  paidOffers:Readonly<Record<BuilderPackageKey,Readonly<{monthlyCredits:string;nativeStorageBytes:string;unitAmountMinor:number}>>>;
}>;
export type BuilderCommercialRevision=PolicyRevision<BuilderCommercialPolicy>;
const product="builder_commercial" as const;
const invalid=()=>{throw Error("BUILDER_COMMERCIAL_POLICY_INVALID");};
function exact(value:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(value,k)))return invalid();
  return value as Record<string,unknown>;
}
function quantity(value:unknown):string{
  if(typeof value!=="string"||! /^[1-9][0-9]{0,18}$/.test(value))return invalid();
  return positiveInteger(value,"COMMERCIAL_QUANTITY").toString();
}
export function builderMonthlyCreditUnits(value:string):bigint{
  const credits=positiveInteger(quantity(value),"MONTHLY_CREDITS");
  const factor=positiveInteger(ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion.creditUnitsPerCredit,"UNITS_PER_CREDIT");
  return positiveInteger((credits*factor).toString(),"MONTHLY_CREDIT_UNITS");
}
export function parseBuilderCommercialPolicy(value:unknown):BuilderCommercialPolicy{
  const hasStorage=!!value&&typeof value==="object"&&Object.prototype.hasOwnProperty.call(value,"freeNativeStorageBytes");
  const root=exact(value,hasStorage?["schemaVersion","freeMonthlyCredits","freeNativeStorageBytes","paidOffers"]:["schemaVersion","freeMonthlyCredits","paidOffers"]);
  if(root.schemaVersion!==1)return invalid();
  const freeMonthlyCredits=quantity(root.freeMonthlyCredits);
  const freeNativeStorageBytes=hasStorage?quantity(root.freeNativeStorageBytes):undefined;
  let previousCredits=builderMonthlyCreditUnits(freeMonthlyCredits),previousStorage=BigInt(freeNativeStorageBytes??"0"),previousPrice=0;
  const paid=exact(root.paidOffers,BUILDER_PACKAGE_KEYS);
  const entries=BUILDER_PACKAGE_KEYS.map(key=>{
    const row=exact(paid[key],["monthlyCredits","nativeStorageBytes","unitAmountMinor"]);
    const monthlyCredits=quantity(row.monthlyCredits),nativeStorageBytes=quantity(row.nativeStorageBytes);
    const credits=builderMonthlyCreditUnits(monthlyCredits),storage=BigInt(nativeStorageBytes),price=row.unitAmountMinor;
    if(typeof price!=="number"||!Number.isSafeInteger(price)||price<=previousPrice||price>99999999||credits<=previousCredits||storage<=previousStorage)return invalid();
    previousCredits=credits;previousStorage=storage;previousPrice=price;
    return [key,Object.freeze({monthlyCredits,nativeStorageBytes,unitAmountMinor:price})] as const;
  });
  return Object.freeze({schemaVersion:1,freeMonthlyCredits,...(freeNativeStorageBytes===undefined?{}:{freeNativeStorageBytes}),paidOffers:Object.freeze(Object.fromEntries(entries) as BuilderCommercialPolicy["paidOffers"])});
}
/** Historical policy rows omit storage; their issued default is 1 GiB. */
export function builderFreeStorageBytes(configuration:BuilderCommercialPolicy):bigint {
  return configuration.freeNativeStorageBytes===undefined?BUILDER_FREE_STORAGE_BYTES:positiveInteger(quantity(configuration.freeNativeStorageBytes),"FREE_STORAGE_BYTES");
}
export function readBuilderCommercialRevision(client:Pick<PrismaClient,"$queryRaw">){return readPolicyRevision(client,product,parseBuilderCommercialPolicy);}
export function listBuilderCommercialHistory(client:Pick<PrismaClient,"$queryRaw">){return listPolicyHistory(client,product,parseBuilderCommercialPolicy);}
/** Only the existing authenticated Admin authority may call this. Free credit
 * grants use the new revision prospectively. Paid offers remain proposals. */
export function publishBuilderCommercialRevision(input:{client:PrismaClient;expectedRevisionId:string;actorId:string;configuration:unknown}){
  return publishPolicyRevision(input,product,parseBuilderCommercialPolicy);
}
export function reviewBuilderCommercialOffers(input:{revision:BuilderCommercialRevision;priceIds:Readonly<Record<BuilderPackageKey,string>>;catalog:readonly PlatformPriceRecord[];verifiedPrices:readonly ProviderRecurringPrice[]}){
  const policy=parseBuilderCommercialPolicy(input.revision.configuration);
  const drafts=parseBuilderPackageDrafts(BUILDER_PACKAGE_KEYS.map(key=>({key,priceId:input.priceIds[key],monthlyCredits:policy.paidOffers[key].monthlyCredits,nativeStorageBytes:policy.paidOffers[key].nativeStorageBytes})));
  const plans=reviewBuilderPackageDrafts({drafts,catalog:input.catalog,verifiedPrices:input.verifiedPrices});
  if(plans.some(plan=>plan.currency!=="usd"||plan.unitAmountMinor!==policy.paidOffers[plan.key].unitAmountMinor))throw Error("BUILDER_COMMERCIAL_OFFER_PRICE_MISMATCH");
  return plans;
}
