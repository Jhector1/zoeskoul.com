/** Display only: use the server's current conversion; publication remains authoritative. */
export type CreditEconomics={creditValueUsdNano:string;markupNumerator:string;markupDenominator:string;minimumRequiredMarginUsdNano:string};
export function creditTopUpEconomics(amountUsdMinor:number,creditUnits:string,feeNano:string,unitsPerCredit:string,economics:CreditEconomics|undefined){
 if(!economics||!Number.isSafeInteger(amountUsdMinor)||amountUsdMinor<500||amountUsdMinor>50000)return null;
 const raw=[creditUnits,feeNano,unitsPerCredit,economics.creditValueUsdNano,economics.markupNumerator,economics.markupDenominator,economics.minimumRequiredMarginUsdNano];
 if(raw.some(v=>typeof v!=="string"||! /^(0|[1-9][0-9]{0,18})$/.test(v)))return null;
 const [units,fee,factor,value,markup,denominator,minimum]=raw.map(BigInt) as [bigint,bigint,bigint,bigint,bigint,bigint,bigint];
 if(units<=0n||fee<=0n||factor<=0n||value<=0n||markup<=0n||denominator<=0n||units%factor!==0n||units>9223372036854775807n)return null;
 const divisor=factor*markup;
 const liability=(units*value*denominator+divisor-1n)/divisor;
 const revenue=BigInt(amountUsdMinor)*10000000n;
 const contribution=revenue-liability-fee;
 return {liability,contribution,minimum,covered:contribution>=minimum};
}
