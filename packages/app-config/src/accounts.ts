import {platformPostgres} from "./postgresPolicy";
import { mailApplication } from "./mailApplication";
import { parseConfiguredBrowserOrigins } from "./configuredBrowserOrigins";
import { getLocalAppOrigin, getProductionAppOrigin, normalizeSupportedLocale, websiteRoutingLocale, normalizeConfiguredAppOrigin, type ZoeSkoulDeploymentEnvironment } from "./index";

/** Identity entry point, NOT a product API browser client or implicit CORS grant. */
export const ACCOUNTS_START_PATH = "/api/auth/central/start";
export const ACCOUNTS_ENTRY_PATH = "/api/auth/accounts-entry";
export const WEB_EXCHANGE_PATH = "/api/auth/accounts-session/exchange";

export { mailApplication } from "./mailApplication";

export const accountsApplication = {
  id: "accounts", localPort: 3005, productionOrigin: "https://accounts.zoeskoul.com",
} as const;

export const accountsStagingOrigins = {
  website: "https://zoeskoul.test",
  accounts: "https://accounts.zoeskoul.test",
  builder: "https://zoebuild.test",
  issuer: "https://zoeskoul.test/idp/realms/zoe-staging",
} as const;
export type AccountsEnvironment = ZoeSkoulDeploymentEnvironment | "staging";
type Env = Readonly<Record<string,string|undefined>>;
/** The isolated Payment process has its own pin and cannot inherit the product role. */
export function expectedDatabaseLogin(env:Env=process.env){
  return env.PAYMENT_RUNTIME==="canonical"?"zoeskoul_payment":"zoeskoul_app";
}
/** Only Mail may request a tenant-specific staging login. Keep the generic
 * application/payment role selection unchanged for all other consumers. */
export function accountsStagingDatabaseLogin(env:Env=process.env):string|null {
  if(env.ZOEMAIL_RUNTIME_LOGIN===undefined || env.ZOEMAIL_RUNTIME_LOGIN==="")return expectedDatabaseLogin(env);
  const login=env.ZOEMAIL_RUNTIME_LOGIN;
  return env.ZOEMAIL_STAGING_ENABLED==="1" && env.ZOEMAIL_LOCAL!=="1" &&
    env.PAYMENT_RUNTIME!=="canonical" && env.ZOESKOUL_MAIL_ORIGIN===mailApplication.stagingOrigin &&
    env.AUTH_URL===mailApplication.stagingOrigin && !!env.ZOEMAIL_BUSINESS &&
    /^zoe_mail_tenant_[a-z0-9_]{1,47}$/.test(login) ? login:null;
}
/** Explicit request is fail-closed even when its configuration is malformed. */
export function accountsStagingRequested(env:Env=process.env):boolean {
  const flag=env.ZOESKOUL_ACCOUNTS_CENTRAL_STAGING;
  return env.NODE_ENV==="production" && flag!==undefined && flag!=="" && flag!=="false";
}
export function accountsStagingConfigured(env:Env=process.env):boolean {
  if(!accountsStagingRequested(env) || env.ZOESKOUL_ACCOUNTS_CENTRAL_STAGING!=="true" ||
    env.VERCEL_ENV==="preview" || env.ZOESKOUL_ACCOUNTS_CENTRAL_PROD!=="false" ||
    env.ZOESKOUL_ACCOUNTS_CENTRAL_DEV==="true" || env.ZOESKOUL_ACCOUNTS_ENTRY_ENABLED!=="true" ||
    env.ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY!=="reauthenticate" ||
    env.ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN!==accountsStagingOrigins.website ||
    env.ZOESKOUL_ACCOUNTS_ORIGIN!==accountsStagingOrigins.accounts ||
    env.KEYCLOAK_ISSUER!==accountsStagingOrigins.issuer ||
    !/^[1-9][0-9]{8,19}$/.test(env.ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID??"") ||
    env.ZOESKOUL_GOOGLE_CLIENT_ID || env.ZOESKOUL_GOOGLE_CLIENT_SECRET)return false;
  try {
    const db=new URL(env.DATABASE_URL??"");
    const redis=new URL(env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL??"");
    return (db.protocol==="postgresql:"||db.protocol==="postgres:") && db.hostname===platformPostgres.host &&
      db.port==="5432" && db.pathname==="/zoeskoul" && db.username===accountsStagingDatabaseLogin(env) && !!db.password &&
      (db.searchParams.get("schema")??"public")==="public" &&
      [...db.searchParams.keys()].every(k=>["schema","sslmode","connection_limit","pool_timeout","connect_timeout","pgbouncer","application_name","statement_cache_size"].includes(k)) &&
      redis.protocol==="redis:" && redis.hostname==="zoebuild-handoff-redis" && redis.port==="6379" &&
      redis.pathname==="/0" && !!redis.password && !redis.search && !redis.hash;
  }catch{return false;}
}
/** Mail has an independent, explicit staging admission gate. Do not infer it
 * from a hostname, NODE_ENV, or the generic trusted-browser-origin list. */
export function accountsStagingMailEnabled(env:Env=process.env):boolean {
  return accountsStagingConfigured(env) && env.ZOEMAIL_STAGING_ENABLED==="1" &&
    env.ZOESKOUL_MAIL_ORIGIN===mailApplication.stagingOrigin &&
    parseConfiguredBrowserOrigins(env.ZOESKOUL_TRUSTED_BROWSER_ORIGINS).has(mailApplication.stagingOrigin);
}
/** The web runtime must never use the general application role. */
export function mailStagingRuntimeConfigured(env:Env=process.env):boolean {
  return !!env.ZOEMAIL_RUNTIME_LOGIN && accountsStagingDatabaseLogin(env)===env.ZOEMAIL_RUNTIME_LOGIN &&
    accountsStagingMailEnabled(env) && (env.AUTH_SECRET?.length??0)>=32 &&
    (!env.NEXTAUTH_URL || env.NEXTAUTH_URL===mailApplication.stagingOrigin);
}
// One dedicated business per deployment. No tenant identifier from Host,
// headers, URLs or cookies participates in selecting database credentials.
export function accountsProductionMailEnabled(env:Env=process.env) {
  return env.NODE_ENV==="production" && env.VERCEL_ENV!=="preview" &&
    env.ZOEMAIL_PRODUCTION_ENABLED==="1" && env.ZOEMAIL_STAGING_ENABLED!=="1" && env.ZOEMAIL_LOCAL!=="1" &&
    env.ZOESKOUL_ACCOUNTS_CENTRAL_PROD==="true" && env.ZOESKOUL_ACCOUNTS_CENTRAL_STAGING==="false" &&
    env.ZOESKOUL_ACCOUNTS_CENTRAL_DEV!=="true" && env.ZOESKOUL_ACCOUNTS_ENTRY_ENABLED==="true" &&
    env.ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY==="reauthenticate" &&
    env.ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN===getProductionAppOrigin("website") &&
    env.ZOESKOUL_ACCOUNTS_ORIGIN===accountsApplication.productionOrigin &&
    env.ZOESKOUL_MAIL_ORIGIN===mailApplication.productionOrigin &&
    parseConfiguredBrowserOrigins(env.ZOESKOUL_TRUSTED_BROWSER_ORIGINS).has(mailApplication.productionOrigin);
}
export function mailProductionRuntimeConfigured(env:Env=process.env) {
  if(!accountsProductionMailEnabled(env) || env.PAYMENT_RUNTIME==="canonical" ||
     env.AUTH_URL!==mailApplication.productionOrigin || (env.NEXTAUTH_URL && env.NEXTAUTH_URL!==env.AUTH_URL) ||
     !/^[a-f0-9]{64}$/.test(env.AUTH_SECRET??"") || !/^[1-9][0-9]{15,19}$/.test(env.ZOEMAIL_DB_SYSTEM_ID??"") ||
     !/^[a-zA-Z0-9_-]{1,128}$/.test(env.ZOEMAIL_BUSINESS??"") ||
     !/^zoe_mail_tenant_[a-f0-9]{32}$/.test(env.ZOEMAIL_RUNTIME_LOGIN??"")) return false;
  try {
    const db=new URL(env.DATABASE_URL??""), redis=new URL(env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL??"");
    return db.protocol==="postgresql:" && db.host===platformPostgres.hostPort && db.pathname==="/zoeskoul" &&
      db.username===env.ZOEMAIL_RUNTIME_LOGIN && !!db.password && !db.search && !db.hash &&
      redis.protocol==="redis:" && redis.host==="zoebuild-handoff-redis:6379" && redis.pathname==="/0" &&
      !!redis.password && !redis.hash && !redis.search;
  } catch {return false;}
}
export function accountsStagingCallbackAllowed(url:URL):boolean {
  return !url.username && !url.password &&
    (url.origin===accountsStagingOrigins.website || url.origin===accountsStagingOrigins.builder ||
      (accountsStagingMailEnabled() && url.href===mailApplication.stagingOrigin+"/"));
}

export function resolveAccountsOrigin(environment: AccountsEnvironment, configured?: string | null): string | null {
  if(environment==="staging")return configured===accountsStagingOrigins.accounts?configured:null;
  const origin = normalizeConfiguredAppOrigin(configured);
  if (configured?.trim() && !origin) return null;
  if (origin) {
    const url = new URL(origin);
    if (environment === "production") return origin === accountsApplication.productionOrigin ? origin : null;
    if (url.protocol === "https:") return origin;
    if ((environment === "development" || environment === "test") && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return origin;
    return null;
  }
  if (environment === "preview") return null;
  return environment === "production" ? accountsApplication.productionOrigin : `http://localhost:${accountsApplication.localPort}`;
}

/** Requested authority is deliberately distinct from validated configuration.
 * A malformed production request must fail closed, not fall back to Web OAuth. */
export function accountsProductionRequested(env:Readonly<Record<string,string|undefined>> = process.env):boolean {
  const flag=env.ZOESKOUL_ACCOUNTS_CENTRAL_PROD;
  // The same fail-closed HTTPS authority guards apply to staging.
  return accountsStagingRequested(env) || (env.NODE_ENV==="production" && flag!==undefined && flag!=="" && flag!=="false");
}
export function accountsExchangeRequested(env:Readonly<Record<string,string|undefined>> = process.env):boolean {
  return accountsProductionRequested(env) || (env.NODE_ENV==="development" && env.ZOESKOUL_ACCOUNTS_CENTRAL_DEV==="true");
}

export const ACCOUNTS_LOGOUT_PATH = "/api/auth/central/logout";
export const LOGOUT_COMPLETE_PATH = ACCOUNTS_LOGOUT_PATH + "/complete";
export type LogoutProduct = "website" | "builder" | "zoemail";

// The editor has no Accounts credentials or runtime gates. Match the whole
// deployment tuple before accepting a service-issued navigation ticket.
export function logoutOrigins(website: string) {
  if (website === accountsStagingOrigins.website) return accountsStagingOrigins;
  if (website === getProductionAppOrigin("website")) {
    return {website, builder: getProductionAppOrigin("zoebuild"), accounts: accountsApplication.productionOrigin};
  }
  if (website === getLocalAppOrigin("website")) {
    return {website, builder: "https://zoebuild-editor.localhost", accounts: "http://127.0.0.1:3005"};
  }
  throw Error("Invalid logout deployment");
}

export function logoutHome(website: string, product: LogoutProduct, locale: string) {
  const origins = logoutOrigins(website);
  if (product === "website") return new URL("/" + websiteRoutingLocale(locale), origins.website);
  if (product === "zoemail" && website===getProductionAppOrigin("website") && accountsProductionMailEnabled())
    return new URL("/",mailApplication.productionOrigin);
  if (product === "zoemail" && website===accountsStagingOrigins.website && accountsStagingMailEnabled())
    return new URL("/",mailApplication.stagingOrigin);
  if (product !== "builder") throw Error("Invalid logout product");
  // /{locale} redirects to protected projects. Keep the preferences cookie.
  const home = new URL("/", origins.builder);
  home.searchParams.set("locale", normalizeSupportedLocale(locale));
  return home;
}

export function explicitLogoutPost(request: Request, origin: string) {
  const site = request.headers.get("sec-fetch-site");
  return request.method === "POST" && !request.headers.has("authorization") &&
    request.headers.get("origin") === origin && (site === null || site === "same-origin");
}

/** Admin, Student and Teacher are browser shells of the Website identity.
 * Only canonical application origins in the same deployment may initiate a
 * silent exchange. Builder retains its separate, centrally revocable handoff. */
export function websiteSessionApplication(url: URL, website: string): boolean {
  if (url.username || url.password || url.href.length > 4096) return false;
  const origins = website === getProductionAppOrigin("website") ? getProductionAppOrigin :
    website === getLocalAppOrigin("website") ? getLocalAppOrigin : null;
  if (!origins) return false;
  return (["admin", "student", "teacher"] as const).some(app => origins(app) === url.origin);
}
