/** Public-safe timestamps for the protected operator monitor; no approval refs,
 * price details, provider keys or arbitrary exception messages. */
const WEEK_MS=7*24*60*60*1000;
const WARN_MS=3*24*60*60*1000;
export type BillingApprovalHealth={state:"ready"|"renewal_due"|"expired"|"unavailable";observedAt:number;expiresAt:string|null};
export function summarizeBillingApprovalHealth(timestamps:readonly string[],now:number,gateReady:boolean,effectiveUntil?:string,verificationWarning=false):BillingApprovalHealth {
  const unavailable:BillingApprovalHealth={state:"unavailable",observedAt:now,expiresAt:null};
  if(!Number.isFinite(now)||timestamps.length!==3)return unavailable;
  const dates=timestamps.map(t=>Date.parse(t));
  if(dates.some(t=>!Number.isFinite(t)||t>now))return unavailable;
  const expires=effectiveUntil===undefined?Infinity:Date.parse(effectiveUntil);
  if(Number.isNaN(expires))return unavailable;
  const warning=verificationWarning||dates[2]!+WEEK_MS-now<=WARN_MS||expires-now<=WARN_MS;
  const state=expires<=now?"expired":!gateReady?"unavailable":warning?"renewal_due":"ready";
  return {state,observedAt:now,expiresAt:effectiveUntil??null};
}
