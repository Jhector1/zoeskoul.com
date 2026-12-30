import {expectedDatabaseLogin} from "@zoeskoul/app-config/accounts";
export {assertLiveBuilderCatalog} from "@zoeskoul/platform-server/billing/platformBuilderPlans";
type Env = Readonly<Record<string, string | undefined>>;

/** Bootstrap selection is a Payments operation. The catalog reader independently
 * proves the actual primary, cluster, schema and login on the serving connection. */
export function liveBuilderCheckoutConfigured(env: Env): boolean {
  try {
    const db = new URL(env.DATABASE_URL ?? "");
    const redis = new URL(env.UPSTASH_REDIS_REST_URL ?? "");
    return env.NODE_ENV === "production" && env.PAYMENT_RUNTIME === "canonical" &&
      env.PAYMENT_ENVIRONMENT === "live" && env.PAYMENT_DATABASE === "zoeskoul" &&
      (env.ZOEBUILD_BILLING_ENVIRONMENT === undefined || env.ZOEBUILD_BILLING_ENVIRONMENT === "production") &&
      /^sk_live_[A-Za-z0-9_]+$/.test(env.LEARNOIR_STRIPE_SECRET_KEY ?? "") &&
      /^[1-9][0-9]{0,19}$/.test(env.PAYMENT_DB_SYSTEM_ID ?? "") &&
      env.PAYMENT_DB_SYSTEM_ID === env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID &&
      db.protocol === "postgresql:" && db.host === "zoeskoul-postgres17:5432" &&
      db.pathname === "/zoeskoul" && db.username === expectedDatabaseLogin(env) &&
      !!db.password && !db.search && !db.hash &&
      !["ADMIN_DATABASE_URL","WEB_DATABASE_URL","DIRECT_URL","MIGRATION_DATABASE_URL","PGOPTIONS","PGSERVICE","PGSERVICEFILE"]
        .some(key => env[key] !== undefined) &&
      redis.protocol === "https:" && !redis.username && !redis.password && !!env.UPSTASH_REDIS_REST_TOKEN?.trim();
  } catch { return false; }
}
/** Initial release bootstrap only. The verified DB head takes precedence. */
export function selectedLiveBuilderRevision(env:Env):string|null {
  const revision=env.ZOEBUILD_V1_LIVE_REVISION_ID;
  return liveBuilderCheckoutConfigured(env)&&revision&&/^[a-f0-9]{64}$/.test(revision)?revision:null;
}
