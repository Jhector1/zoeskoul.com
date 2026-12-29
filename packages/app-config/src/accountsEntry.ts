import { websiteRoutingLocale, getProductionAppOrigin, normalizeSupportedLocale, normalizeConfiguredAppOrigin, resolveAppOrigin } from "./index";
import { resolveAccountsOrigin, accountsStagingRequested, accountsStagingConfigured, accountsStagingOrigins, accountsStagingCallbackAllowed, type AccountsEnvironment } from "./accounts";
import { resolveAuthRedirect } from "./authRedirect";

type Query = Record<string, string | string[] | undefined>;
const single = (value: Query[string]) => typeof value === "string" ? value : undefined;
export function accountsEnvironment(): AccountsEnvironment {
  if (accountsStagingRequested()) return "staging";
  if (process.env.VERCEL_ENV === "preview") return "preview";
  if (process.env.NODE_ENV === "production") return "production";
  return process.env.NODE_ENV === "test" ? "test" : "development";
}
/** Compatibility phase: Web still issues the actual OAuth and product sessions.
 * Do not set cookies or copy JWTs here. The next phase replaces this bridge. */
export function resolveAccountsEntry(args: {
  locale: string; query: Query; environment: AccountsEnvironment;
  websiteOrigin?: string; accountsOrigin?: string;
}): { locale: string; href: string | null } {
  const locale = normalizeSupportedLocale(args.locale);
  const websiteLocale = websiteRoutingLocale(locale);
  const result = (href: string | null) => ({ locale, href });
  const own = resolveAccountsOrigin(args.environment, args.accountsOrigin);
  if (!own) return result(null);
  const configured = normalizeConfiguredAppOrigin(args.websiteOrigin);
  if (args.websiteOrigin?.trim() && !configured) return result(null);
  if(args.environment==="staging" && args.websiteOrigin!==accountsStagingOrigins.website)return result(null);
  const website = resolveAppOrigin({ appId: "website", configuredOrigin: configured, deploymentEnvironment: args.environment==="staging"?"production":args.environment });
  if (!website || website === own || (args.environment === "production" && website !== getProductionAppOrigin("website"))) return result(null);
  const local = args.environment === "development" || args.environment === "test";
  const u = new URL(website);
  if (u.protocol !== "https:" && !(local && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))) return result(null);
  const raw = single(args.query.callbackUrl) ?? "";
  let callbackUrl = resolveAuthRedirect({ url: raw.length <= 4096 ? raw : "", baseUrl: website, includeLocalApps: local, fallbackPath: `/${websiteLocale}` });
  const destination = new URL(callbackUrl);
  // Avoid looping through Accounts or another login entry. The existing
  // ZoeBuild ticket issuer is an intentional, server-validated return target.
  let decodedPath: string;
  try { decodedPath = decodeURIComponent(destination.pathname); } catch { decodedPath = "/authenticate"; }
  const path = decodedPath.replace(/^\/(en|es|fr|ht)(?=\/|$)/, "");
  if ((args.environment === "staging" && !accountsStagingCallbackAllowed(destination)) ||
      (args.environment === "production" && destination.protocol !== "https:") ||
      isAccountsEntryOrigin(destination.origin, args.environment, args.accountsOrigin) || /^\/(authenticate|auth\/(signin|error)|logout)(?:\/|$)/i.test(path) ||
      (/^\/api\/auth(?:\/|$)/.test(path) && !(destination.origin === website && destination.pathname === "/api/auth/build-handoff/issue"))) {
    callbackUrl = new URL(`/${websiteLocale}`, website).toString();
  }
  const entry = new URL(`/${websiteLocale}/authenticate`, website);
  entry.searchParams.set("callbackUrl", callbackUrl);
  const reason = single(args.query.reason);
  if (reason && /^[a-z_]{1,60}$/.test(reason)) entry.searchParams.set("reason", reason);
  const resource = single(args.query.resource);
  if (resource && resource.length <= 180 && !/[\u0000-\u001f\u007f]/.test(resource)) entry.searchParams.set("resource", resource);
  return result(entry.toString());
}

/** Public bridge remains disabled in deployed environments until explicitly configured. */
export function accountsEntryEnabled(environment: AccountsEnvironment): boolean {
  if(environment==="staging")return accountsStagingConfigured();
  return environment === "development" || environment === "test" || process.env.ZOESKOUL_ACCOUNTS_ENTRY_ENABLED === "true";
}

/** Require the exact Accounts origin, never wildcard subdomains or arbitrary loopback ports. */
export function isAccountsEntryOrigin(origin: string | null, environment: AccountsEnvironment, configured?: string): boolean {
  const expected = resolveAccountsOrigin(environment, configured);
  if (!expected || !origin) return false;
  if (origin === expected) return true;
  return !configured?.trim() && (environment === "development" || environment === "test") && origin === "http://127.0.0.1:3005";
}
