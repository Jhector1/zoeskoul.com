/** Canonical V1 Free allowance. Native storage is retained managed binary bytes. */
export const BUILDER_FREE_MONTHLY_UNITS = 50000n;
export const BUILDER_FREE_STORAGE_BYTES = 1073741824n;

/** UTC calendar-month window; the end is exclusive and unused units expire. */
export function builderFreeMonthlyWindow(now:Date) {
  if (!Number.isFinite(now.getTime())) throw Error("V1_FREE_PERIOD_INVALID");
  const start=new Date(now.getTime());
  start.setUTCDate(1);start.setUTCHours(0,0,0,0);
  const end=new Date(start.getTime());end.setUTCMonth(end.getUTCMonth()+1);
  if (!Number.isFinite(end.getTime())) throw Error("V1_FREE_PERIOD_INVALID");
  return {periodKey:start.toISOString().slice(0,7),startsAt:start,expiresAt:end} as const;
}

/** Test billing remains fenced to the local development database and test Stripe.
 * This is an environment boundary, never customer entitlement. */
export function isBuilderV1LocalTestDatabase(env:Readonly<Record<string,string|undefined>>):boolean {
  if(env.NODE_ENV!=="development"&&env.NODE_ENV!=="test")return false;
  try {
    const db=new URL(env.DATABASE_URL??"");
    return ["postgres:","postgresql:"].includes(db.protocol)&&["localhost","127.0.0.1","[::1]"].includes(db.hostname)&&db.port==="55432"&&db.pathname==="/learnoir_db"&&(db.searchParams.get("schema")??"public")==="public"&&!db.searchParams.has("options");
  } catch { return false; }
}
