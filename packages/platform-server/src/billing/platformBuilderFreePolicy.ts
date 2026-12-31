import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {expectedDatabaseLogin} from "@zoeskoul/app-config/accounts";
/** Previously issued Free lots are authoritative for their original period.
 * Only call with an owner-scoped, identity-checked persisted monthly lot. A
 * later commercial revision must not rewrite an issued grant. */
export function existingBuilderFreeMonthlyUnits(units:bigint):bigint {
  if(typeof units!=="bigint"||units<=0n||units>9223372036854775807n||units%1000n!==0n)throw Error("V1_FREE_MONTHLY_GRANT_INVALID");
  return units;
}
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


/** Explicit sandbox deployment, separate from the local development pilot.
 * The operator pins the independently provisioned staging cluster. Never use
 * the production cluster identity as the staging pin. Configuration is not
 * database proof; callers must verify the connected cluster before mutation. */
type BillingEnvironment = Readonly<Record<string,string|undefined>>;
export function isBuilderStagingBilling(env:BillingEnvironment):boolean {
  return env.ZOEBUILD_BILLING_ENVIRONMENT === "staging";
}
export function isBuilderStagingBillingConfigured(env:BillingEnvironment):boolean {
  if(!isBuilderStagingBilling(env)||env.NODE_ENV!=="production"||
    !/^sk_test_[A-Za-z0-9_]+$/.test(env.LEARNOIR_STRIPE_SECRET_KEY??"")||
    env.ZOEBUILD_V1_TEST_CHECKOUT!=="1"||env.ZOEBUILD_V1_TEST_FULFILLMENT!=="1"||
    !/^[a-f0-9]{64}$/.test(env.ZOEBUILD_V1_TEST_REVISION_ID??"")||env.ZOEBUILD_V1_LIVE_REVISION_ID||
    !/^[1-9][0-9]{0,19}$/.test(env.ZOEBUILD_STAGING_DB_SYSTEM_ID??"")||
    env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID!==env.ZOEBUILD_STAGING_DB_SYSTEM_ID)return false;
  try {
    const db=new URL(env.DATABASE_URL??"");
    const parameters=["schema","sslmode","connection_limit","pool_timeout","connect_timeout","pgbouncer","application_name","statement_cache_size"];
    if([...db.searchParams.keys()].some(k=>!parameters.includes(k))||db.searchParams.getAll("schema").length>1)return false;
    return ["postgres:","postgresql:"].includes(db.protocol)&&db.hostname===platformPostgres.host&&
      (!db.port||db.port==="5432")&&db.pathname==="/zoeskoul"&&db.username===expectedDatabaseLogin(env)&&
      (db.searchParams.get("schema")??"public")==="public"&&
      !db.searchParams.has("options")&&!db.searchParams.has("host")&&!db.searchParams.has("hostaddr");
  }catch{return false;}
}
/** Unknown deployment modes and accidental production-mode test keys fail closed. */
export function assertBuilderStripeEnvironment(env:BillingEnvironment):void {
  const mode=env.ZOEBUILD_BILLING_ENVIRONMENT;
  if(mode!==undefined&&mode!=="production"&&mode!=="staging")throw Error("BUILDER_STAGING_BILLING_ENVIRONMENT_REQUIRED");
  if(isBuilderStagingBilling(env)||(env.NODE_ENV==="production"&&env.LEARNOIR_STRIPE_SECRET_KEY?.trim().startsWith("sk_test_"))){
    if(!isBuilderStagingBillingConfigured(env))throw Error("BUILDER_STAGING_BILLING_ENVIRONMENT_REQUIRED");
  }
}
/** Actual identity of the connected database, not merely its URL or name. */
export async function verifyBuilderStagingBillingDatabase(client:{ $queryRaw<T>(query:TemplateStringsArray,...values:unknown[]):PromiseLike<T> },env:BillingEnvironment):Promise<boolean> {
  if(!isBuilderStagingBillingConfigured(env))return false;
  const rows=await client.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='zoeskoul' AND current_schema()='public' AND inet_server_port()=5432 AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${env.ZOEBUILD_STAGING_DB_SYSTEM_ID} FROM pg_control_system()) AND current_user::text=${expectedDatabaseLogin(env)} AND session_user=current_user AS ok`;
  return rows.length===1&&rows[0]?.ok===true;
}
export async function assertBuilderStagingBillingDatabase(client:Parameters<typeof verifyBuilderStagingBillingDatabase>[0],env:BillingEnvironment):Promise<void> {
  assertBuilderStripeEnvironment(env);
  if(isBuilderStagingBilling(env)&&!await verifyBuilderStagingBillingDatabase(client,env))throw Error("BUILDER_STAGING_DATABASE_IDENTITY_REQUIRED");
}
