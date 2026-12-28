import { createHash } from "node:crypto";
import Stripe from "stripe";
import { paymentProviders, type PaymentProvider } from "@zoeskoul/provider-contracts";
import { assertSquareSandboxPaymentReadScopes, requiredSquareSandboxScopes } from "./square-sandbox-payment-scope";
import { check, hash, id, mode, publicOrigin, setting } from "../security";

export type Provider = Exclude<PaymentProvider, "natcash">;
export function enabled(name: string): Provider {
  check(name === "stripe" || name === "square" || name === "moncash");
  check(process.env["PAYMENT_" + name.toUpperCase() + "_MODE"] === mode());
  return name;
}
export function supports(provider: Provider, currency: string) {
  return (paymentProviders[provider].currencies as readonly string[]).includes(currency);
}
export function stripe() {
  const key = setting("PAYMENT_CONNECT_KEY");
  check(key.startsWith("sk_" + mode() + "_") && key !== process.env.LEARNOIR_STRIPE_SECRET_KEY);
  const client = new Stripe(key, { timeout: 8000, maxNetworkRetries: 0 });
  client.on("response", ({ elapsed, status }) =>
    console.info(JSON.stringify({ event: "provider.response", provider: "stripe", elapsedMs: elapsed, status })),
  );
  return client;
}
export async function stripeHealth(account: string) {
  const a = await stripe().accounts.retrieve(id(account));
  check(a.id === account && a.charges_enabled && a.country === "US" && a.default_currency === "usd");
  return a.id;
}
export const squareBase = () =>
  mode() === "test" ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com";
export function squareId() {
  const v = setting("PAYMENT_SQUARE_APP_ID");
  check(v.startsWith("sandbox-") === (mode() === "test"));
  return v;
}
export function authorizeUrl(provider: "stripe" | "square", state: string, redirect: string, verifier: string) {
  if (provider === "stripe")
    return stripe().oauth.authorizeUrl({
      client_id: setting("PAYMENT_CONNECT_CLIENT_ID"),
      response_type: "code",
      scope: "read_write",
      state,
      redirect_uri: redirect,
    });
  const url = new URL(squareBase() + "/oauth2/authorize");
  url.search = new URLSearchParams({
    client_id: squareId(),
    scope: requiredSquareSandboxScopes.join(" "),
    state,
    session: "false",
    redirect_uri: redirect,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  }).toString();
  return url.href;
}
async function request(provider: "moncash" | "square", url: string, options: RequestInit) {
  const start = Date.now();
  let status = 0;
  try {
    const response = await fetch(url, { ...options, redirect: "error" });
    status = response.status;
    return response;
  } finally {
    console.info(JSON.stringify({ event: "provider.response", provider, status, elapsedMs: Date.now() - start }));
  }
}
export async function square<T>(path: string, access?: string, data?: object, revoke = false): Promise<T> {
  check(/^\/(oauth2|v2)\/[a-zA-Z0-9_/-]+$/.test(path));
  const response = await request("square", squareBase() + path, {
    method: data ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "Square-Version": "2026-12-16",
      ...(revoke
        ? { Authorization: "Client " + setting("PAYMENT_SQUARE_SECRET") }
        : access
          ? { Authorization: "Bearer " + access }
          : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  check(response.ok);
  const payload = await response.json();
  check(payload && !payload.errors?.length);
  return payload as T;
}
export type Tokens = { access: string; refresh: string };
export type MonKeys = { client: string; secret: string; access?: string };
export async function squareHealth(account: string, access: string) {
  const status = await square("/oauth2/token/status", access, {});
  assertSquareSandboxPaymentReadScopes(status, { merchantId: account, clientId: squareId() });
  const data = await square<{
    locations: { id: string; status: string; currency: string; country: string; merchant_id: string }[];
  }>("/v2/locations", access);
  const locations = data.locations
    .filter(
      (l) => l.status === "ACTIVE" && l.currency === "USD" && l.country === "US" && l.merchant_id === account,
    )
    .map((l) => id(l.id));
  check(locations.length);
  return locations;
}
export async function squareToken(
  grant: { code: string; code_verifier: string; redirect_uri: string } | { refresh_token: string },
  expected?: string,
) {
  const result = await square<{
    access_token: string;
    refresh_token: string;
    merchant_id: string;
    expires_at: string;
    token_type: string;
  }>("/oauth2/token", undefined, {
    client_id: squareId(),
    grant_type: "code" in grant ? "authorization_code" : "refresh_token",
    ...grant,
  });
  const account = id(result.merchant_id),
    expiresAt = new Date(result.expires_at);
  check(!expected || account === expected);
  check(
    result.token_type === "bearer" &&
      expiresAt.getTime() > Date.now() + 30000 &&
      expiresAt.getTime() < Date.now() + 40 * 86400000,
  );
  const tokens = { access: result.access_token, refresh: result.refresh_token };
  for (const v of Object.values(tokens)) check(typeof v === "string" && /^[!-~]{8,4096}$/.test(v));
  const locations = await squareHealth(account, tokens.access);
  return { account, expiresAt, tokens, locations };
}
export async function revoke(provider: Provider, account: string) {
  if (provider === "stripe") {
    const r = await stripe().oauth.deauthorize({
      client_id: setting("PAYMENT_CONNECT_CLIENT_ID"),
      stripe_user_id: account,
    });
    check(r.stripe_user_id === account);
  }
  if (provider === "square") {
    const r = await square<{ success: boolean }>(
      "/oauth2/revoke",
      undefined,
      { client_id: squareId(), merchant_id: account },
      true,
    );
    check(r.success === true);
  }
}
export const monBase = () =>
  mode() === "test" ? "https://sandbox.moncashbutton.digicelgroup.com" : "https://moncashbutton.digicelgroup.com";
async function monRequest(path: string, authorization: string, body: string) {
  const r = await request("moncash", monBase() + "/Api" + path, {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: authorization,
      Accept: "application/json",
      "Content-Type": path === "/oauth/token" ? "application/x-www-form-urlencoded" : "application/json",
    },
    body,
  });
  check(r.ok);
  const json = await r.json();
  if (json.mode !== undefined) check(json.mode === (mode() === "test" ? "sandbox" : "live"));
  return json;
}
export async function monToken(keys: MonKeys) {
  check(/^[!-9;-~]{1,256}$/.test(keys.client) && /^[!-~]{8,1024}$/.test(keys.secret));
  const basic = Buffer.from(keys.client + ":" + keys.secret).toString("base64");
  const start = Date.now();
  const result = await monRequest(
    "/oauth/token",
    "Basic " + basic,
    "scope=read,write&grant_type=client_credentials",
  );
  check(
    result.token_type?.toLowerCase() === "bearer" &&
      Number.isSafeInteger(result.expires_in) &&
      result.expires_in > 10,
  );
  check(typeof result.access_token === "string" && /^[!-~]{8,4096}$/.test(result.access_token));
  return {
    account: hash(keys.client),
    tokens: { ...keys, access: result.access_token as string },
    locations: [],
    expiresAt: new Date(start + Math.min(3600, result.expires_in) * 1000),
  };
}
export function htg(minor: number) {
  check(Number.isSafeInteger(minor) && minor > 0 && minor <= 2147483647);
  const digits = String(minor).padStart(3, "0");
  return digits.slice(0, -2) + "." + digits.slice(-2);
}
export async function monCheckout(access: string, attempt: string, minor: number) {
  const r = await monRequest(
    "/v1/CreatePayment",
    "Bearer " + access,
    '{"orderId":' + JSON.stringify(id(attempt)) + ',"amount":' + htg(minor) + "}",
  );
  check(r.status === 202 && typeof r.payment_token?.token === "string" && r.payment_token.token.length > 0);
  return monBase() + "/Moncash-middleware/Payment/Redirect?token=" + encodeURIComponent(r.payment_token.token);
}
export async function monVerify(access: string, attempt: string, minor: number, transactionId?: string) {
  const r = await monRequest(
    transactionId ? "/v1/RetrieveTransactionPayment" : "/v1/RetrieveOrderPayment",
    "Bearer " + access,
    JSON.stringify(transactionId ? { transactionId: id(transactionId) } : { orderId: id(attempt) }),
  );
  const p = r.payment;
  check(
    r.status === 200 &&
      p?.message === "successful" &&
      p.reference === attempt &&
      (!transactionId || p.transaction_id === transactionId),
  );
  const cost = String(p.cost);
  check(/^\d{1,8}(\.\d{1,2})?$/.test(cost));
  const [whole, fraction = ""] = cost.split(".");
  check(BigInt(whole + fraction.padEnd(2, "0")) === BigInt(minor));
  return id(p.transaction_id);
}
export const callback = (provider: Provider) => publicOrigin() + "/connect/" + provider;
