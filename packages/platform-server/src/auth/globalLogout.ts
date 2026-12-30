import "server-only";
import {normalizeSupportedLocale} from "@zoeskoul/app-config";
import {accountsStagingOrigins, accountsStagingMailEnabled, LOGOUT_COMPLETE_PATH, logoutHome, logoutOrigins, type LogoutProduct} from "@zoeskoul/app-config/accounts";
import {prisma} from "../prisma";
import {accountsExchangeEnvironment, exchangeHash, exchangeOpaque, isExchangeOpaque,
  type AccountsExchangeConfig, type AccountsIdentity} from "./accountsExchangeProtocol";
import {assertAccountsStagingDatabase} from "./accountsStagingDatabase";
import {getBuildHandoffRedisReady} from "./handoffRedis";
import {revokeAccountSessions} from "./revokeAccountSessions";
import {buildKeycloakEndSessionUrl} from "./providerLogout";

export const logoutHeaders = {"Cache-Control":"no-store", "Referrer-Policy":"no-referrer"};
export const completionSeconds = 120;
export function completionCookie(config: AccountsExchangeConfig) {
  return accountsExchangeEnvironment(config) === "development" ? "zoe-logout-completion" : "__Host-zoe-logout-completion";
}
export type LogoutDestination = {product: LogoutProduct; locale: string};

// The provider hint remains in the encrypted Accounts JWT. Carry only a
// digest of the original shared proof and provider context across hosts.
export function logoutBinding(identity: AccountsIdentity) {
  return exchangeHash(JSON.stringify([identity.userId, identity.authority.epoch,
    identity.authority.expiresAt, identity.provider, identity.keycloakIdToken ?? null]));
}

// Before per-login digests were carried in Builder handoffs, the common
// signed proof was the account id and durable session epoch.
export function builderEpochBinding(userId: string, epoch: string) {
  return exchangeHash(JSON.stringify(["builder", userId, epoch]));
}

function key(config: AccountsExchangeConfig, phase: "logout" | "complete", ticket: string) {
  const environment = accountsExchangeEnvironment(config);
  if (!environment || logoutOrigins(config.website).accounts !== config.accounts) throw Error("Invalid logout configuration");
  return `zoeskoul:accounts-logout:v1:${environment}:${phase}:${exchangeHash(ticket)}`;
}

async function save(config: AccountsExchangeConfig, phase: "logout" | "complete", destination: LogoutDestination, binding: string) {
  if(destination.product==="zoemail" && (accountsExchangeEnvironment(config)!=="staging" || !accountsStagingMailEnabled()))
    throw Error("Logout unavailable");
  await assertAccountsStagingDatabase();
  const ticket = exchangeOpaque();
  const ttl = phase === "logout" ? 60 : completionSeconds;
  const redis = await getBuildHandoffRedisReady();
  const record = {product: destination.product, locale: normalizeSupportedLocale(destination.locale),
    binding, expiresAt: Date.now() + ttl * 1000};
  if (await redis.set(key(config, phase, ticket), JSON.stringify(record), "EX", ttl, "NX") !== "OK")
    throw Error("Logout unavailable");
  return ticket;
}

export async function consumeLogout(config: AccountsExchangeConfig, phase: "logout" | "complete",
  ticket: string, binding: string, priorBuilderBinding?: string): Promise<LogoutDestination | null> {
  if (!isExchangeOpaque(ticket) || !/^[a-f0-9]{64}$/.test(binding)) return null;
  await assertAccountsStagingDatabase();
  const redis = await getBuildHandoffRedisReady();
  const raw = await redis.getdel(key(config, phase, ticket));
  if (!raw || raw.length > 512) return null;
  try {
    const data = JSON.parse(raw);
    const previousBuilder = phase === "logout" && data.product === "builder" &&
      !!priorBuilderBinding && data.binding === priorBuilderBinding;
    if ((!previousBuilder && data.binding !== binding) || !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= Date.now() ||
        (data.product !== "website" && data.product !== "builder" &&
          !(data.product==="zoemail" && accountsExchangeEnvironment(config)==="staging" && accountsStagingMailEnabled())) ||
        typeof data.locale !== "string" || normalizeSupportedLocale(data.locale) !== data.locale) return null;
    return {product: data.product, locale: data.locale};
  } catch { return null; }
}

// Only an authenticated POST may call this. Do not expose a continuation
// unless revocation won the race. An abandoned redirect cannot undo logout.
export async function beginLogout(config: AccountsExchangeConfig, destination: LogoutDestination,
  userId: string, epoch: string, binding: string) {
  if (!epoch) throw Error("Invalid logout session");
  return beginScopedLogout(config,destination,binding,()=>revokeAccountSessions(prisma,userId,getBuildHandoffRedisReady,epoch));
}

// Products with restricted SQL roles can rotate only their scoped member epoch.
export async function beginScopedLogout(config:AccountsExchangeConfig,destination:LogoutDestination,
  binding:string,rotate:()=>Promise<boolean>) {
  if (!/^[a-f0-9]{64}$/.test(binding)) throw Error("Invalid logout session");
  const ticket = await save(config, "logout", destination, binding);
  return await rotate() ? ticket : null;
}

export async function providerLogout(config: AccountsExchangeConfig, identity: AccountsIdentity, destination: LogoutDestination) {
  const environment = accountsExchangeEnvironment(config);
  if (!environment || (environment === "staging" && identity.provider !== "keycloak")) throw Error("Invalid provider");
  if (identity.provider !== "keycloak") return {url: logoutHome(config.website, destination.product, destination.locale)};
  const issuer = process.env.KEYCLOAK_ISSUER;
  const endpoint = buildKeycloakEndSessionUrl({issuer, clientId: process.env.KEYCLOAK_CLIENT_ID,
    postLogoutRedirect: new URL(LOGOUT_COMPLETE_PATH, config.accounts).href, idToken: identity.keycloakIdToken ?? null});
  if (!endpoint) throw Error("Missing provider configuration");
  const url = new URL(endpoint);
  if ((environment === "staging" && issuer !== accountsStagingOrigins.issuer) ||
      (environment === "production" && (url.protocol !== "https:" || url.hostname.endsWith(".test"))) ||
      (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    throw Error("Invalid provider configuration");
  const browser = exchangeOpaque();
  url.searchParams.set("state", await save(config, "complete", destination, exchangeHash(browser)));
  return {url, browser};
}
