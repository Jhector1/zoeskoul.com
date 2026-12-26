import { normalizeConfiguredAppOrigin, type ZoeSkoulDeploymentEnvironment } from "./index";

/** Identity entry point, NOT a product API browser client or implicit CORS grant. */
export const ACCOUNTS_ENTRY_PATH = "/api/auth/accounts-entry";
export const WEB_EXCHANGE_PATH = "/api/auth/accounts-session/exchange";

export const accountsApplication = {
  id: "accounts", localPort: 3005, productionOrigin: "https://accounts.zoeskoul.com",
} as const;

export function resolveAccountsOrigin(environment: ZoeSkoulDeploymentEnvironment, configured?: string | null): string | null {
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
  return env.NODE_ENV==="production" && flag!==undefined && flag!=="" && flag!=="false";
}
export function accountsExchangeRequested(env:Readonly<Record<string,string|undefined>> = process.env):boolean {
  return accountsProductionRequested(env) || (env.NODE_ENV==="development" && env.ZOESKOUL_ACCOUNTS_CENTRAL_DEV==="true");
}
