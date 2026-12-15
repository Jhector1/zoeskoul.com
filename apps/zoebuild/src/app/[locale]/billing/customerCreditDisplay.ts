/** Exact presentation only. Conversion policy and charge authority remain server-side. */
export function formatCustomerCredits(ledgerUnits:string,locale:string):string{
  try{
    const n=BigInt(ledgerUnits);
    const abs=n<0n?-n:n;
    const whole=abs/1000n;
    const fractional=abs%1000n;
    const decimal=new Intl.NumberFormat(locale).formatToParts(1.1).find(p=>p.type==="decimal")?.value??".";
    const part=fractional===0n?"":decimal+fractional.toString().padStart(3,"0").replace(/0+$/,"");
    return `${n<0n?"-":""}${whole.toLocaleString(locale)}${part}`;
  }catch{return "Unavailable";}
}
/** Fixed Stripe pack display: only label divisible ledger amounts as whole credits. */
export function formatPackCreditValue(ledgerUnits:string,locale:string):string{
  try{
    const n=BigInt(ledgerUnits);
    if(n<0n) return "Unavailable";
    return n%1000n===0n?`${(n/1000n).toLocaleString(locale)} credits`:`${n.toLocaleString(locale)} ledger units`;
  }catch{return "Unavailable";}
}

/** Display settled charges only; never infer a charge from a reservation or release. */
export function customerUsageUnits(entry:{kind:string;consumedDeltaUnits?:string}):string|null{
  if(entry.kind!=="consume"||typeof entry.consumedDeltaUnits!=="string"||!/^\d+$/.test(entry.consumedDeltaUnits))return null;
  const units=BigInt(entry.consumedDeltaUnits);
  return units>0n?(-units).toString():null;
}

/** Existing account eligibility is presentation input, not authorization to dispatch. */
export function customerPlanAccess(snapshot:{
  aiAccess:{canGenerateWithAi:boolean;canEditWithAi:boolean};
  freeTextAccess?:{chat:boolean;website:boolean;edit:boolean}|null;
}){
  return {
    generate:snapshot.aiAccess.canGenerateWithAi||snapshot.freeTextAccess?.website===true,
    edit:snapshot.aiAccess.canEditWithAi||snapshot.freeTextAccess?.edit===true,
  };
}
