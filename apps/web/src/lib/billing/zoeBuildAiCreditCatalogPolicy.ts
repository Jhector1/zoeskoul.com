import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";
import type {ApprovedZoeBuildCreditPack} from "./zoeBuildAiCreditStripeFunding";

export const CREDIT_TOPUP_PRODUCT="builder_credit_topup" as const;
export const CREDIT_REVIEW_FIELDS=["stripeLivePrice","merchantProcessingFees","paymentMethodsAndTaxes","refundsDisputesReconciliation","requiredMeteringAndResultRecovery","alertsAuditAndIncidentResponse"] as const;
export type ReviewedCreditPack=ApprovedZoeBuildCreditPack & Readonly<{
  processorFeeUpperBoundUsdNano:string;
  evidenceRefs:Readonly<Record<typeof CREDIT_REVIEW_FIELDS[number],string>>;
}>;
export type CreditCatalogPolicy=Readonly<{schemaVersion:1;conversionVersionId:string;packs:readonly ReviewedCreditPack[]}>;
const invalid=():never=>{throw Error("AI_CREDIT_CATALOG_POLICY_INVALID");};
function exact(v:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(v,k)))return invalid();
  return v as Record<string,unknown>;
}
export function parseCreditCatalogPolicy(value:unknown):CreditCatalogPolicy{
  const root=exact(value,["schemaVersion","conversionVersionId","packs"]);
  if(root.schemaVersion!==1||root.conversionVersionId!==target.conversion.versionId||!Array.isArray(root.packs)||root.packs.length>16)return invalid();
  const ids=new Set<string>();
  const packs=root.packs.map(v=>{
    const p=exact(v,["priceId","amountUsdMinor","creditUnits","processorFeeUpperBoundUsdNano","evidenceRefs"]);
    if(typeof p.priceId!=="string"||!/^price_[A-Za-z0-9_]{1,150}$/.test(p.priceId)||ids.has(p.priceId)||typeof p.amountUsdMinor!=="number"||!Number.isSafeInteger(p.amountUsdMinor)||p.amountUsdMinor<500||p.amountUsdMinor>50000||typeof p.creditUnits!=="string"||! /^[1-9][0-9]{0,18}$/.test(p.creditUnits)||typeof p.processorFeeUpperBoundUsdNano!=="string"||! /^[1-9][0-9]{0,18}$/.test(p.processorFeeUpperBoundUsdNano))return invalid();
    const units=BigInt(p.creditUnits),factor=BigInt(target.conversion.creditUnitsPerCredit);
    if(units>9223372036854775807n||units%factor!==0n)return invalid();
    // Bound the worst-case provider spend using the existing ledger conversion.
    const num=units*BigInt(target.conversion.creditValueUsdNano)*BigInt(target.conversion.markupDenominator);
    const den=factor*BigInt(target.conversion.markupNumerator);
    const cost=(num+den-1n)/den;
    if(cost+BigInt(p.processorFeeUpperBoundUsdNano)+BigInt(target.minimumRequiredMarginUsdNano)>BigInt(p.amountUsdMinor)*10000000n)return invalid();
    const refs=exact(p.evidenceRefs,CREDIT_REVIEW_FIELDS);
    if(CREDIT_REVIEW_FIELDS.some(k=>typeof refs[k]!=="string"||! /^[A-Za-z0-9][A-Za-z0-9._:/#-]{7,199}$/.test(refs[k] as string))||new Set(Object.values(refs)).size!==CREDIT_REVIEW_FIELDS.length)return invalid();
    ids.add(p.priceId);
    return {priceId:p.priceId,amountUsdMinor:p.amountUsdMinor,creditUnits:p.creditUnits,processorFeeUpperBoundUsdNano:p.processorFeeUpperBoundUsdNano,evidenceRefs:refs as ReviewedCreditPack["evidenceRefs"]};
  });
  return {schemaVersion:1,conversionVersionId:target.conversion.versionId,packs};
}
export function sameCreditPackTerms(a:ApprovedZoeBuildCreditPack,b:ApprovedZoeBuildCreditPack):boolean{
  return a.priceId===b.priceId&&a.amountUsdMinor===b.amountUsdMinor&&a.creditUnits===b.creditUnits;
}
export function publicCreditPack(p:ApprovedZoeBuildCreditPack):ApprovedZoeBuildCreditPack{
  return {priceId:p.priceId,amountUsdMinor:p.amountUsdMinor,creditUnits:p.creditUnits};
}
