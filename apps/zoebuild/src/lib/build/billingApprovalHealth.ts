/** Public-safe timestamps for the protected operator monitor; no approval refs,
 * price details, provider keys or arbitrary exception messages. */
const WEEK_MS=7*24*60*60*1000;
const WARN_MS=3*24*60*60*1000;
export type BillingApprovalHealth={state:"ready"|"renewal_due"|"expired"|"unavailable";observedAt:number;expiresAt:string|null};
export function summarizeBillingApprovalHealth(timestamps:readonly string[],now:number,gateReady:boolean,effectiveUntil?:string):BillingApprovalHealth {
  const unavailable:BillingApprovalHealth={state:"unavailable",observedAt:now,expiresAt:null};
  if(!Number.isFinite(now)||timestamps.length!==3)return unavailable;
  const dates=timestamps.map(t=>Date.parse(t));
  if(dates.some(t=>!Number.isFinite(t)||t>now))return unavailable;
  const expires=Math.min(Math.min(dates[0]!,dates[1]!)+WEEK_MS,effectiveUntil?Date.parse(effectiveUntil):Infinity);
  const reviewDue=dates[2]!+WEEK_MS-now<=WARN_MS;
  if(!Number.isFinite(expires))return unavailable;
  const state=expires<=now?"expired":!gateReady?"unavailable":reviewDue||expires-now<=WARN_MS?"renewal_due":"ready";
  return {state,observedAt:now,expiresAt:new Date(expires).toISOString()};
}
