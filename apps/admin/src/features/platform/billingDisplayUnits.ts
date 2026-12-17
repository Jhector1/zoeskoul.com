// Presentation conversion only: API contracts retain exact integer units.
export const USD_CENTS = 100n;
export const USD_NANODOLLARS = 1000000000n;
export const GIB_BYTES = 1073741824n;
export function formatDisplayUnits(value:string,scale:bigint):string {
  if(!/^\d+$/.test(value)||scale<=0n)return "";
  const n=BigInt(value);let remainder=n%scale;let fraction="";
  // All supported scales have finite decimal representations.
  for(let i=0;remainder&&i<30;i++){remainder*=10n;fraction+=String(remainder/scale);remainder%=scale;}
  return remainder?"":`${n/scale}${fraction?`.`+fraction:""}`;
}
export function parseDisplayUnits(value:string,scale:bigint,min=1n,max=9223372036854775807n):string {
  if(value.length>52||!/^\d+(?:\.\d+)?$/.test(value)||scale<=0n)return "";
  const [whole,fraction=""]=value.split(".");const denominator=10n**BigInt(fraction.length);
  const numerator=(BigInt(whole)*denominator+BigInt(fraction||"0"))*scale;
  if(numerator%denominator!==0n)return "";
  const units=numerator/denominator;
  return units>=min&&units<=max?String(units):"";
}
