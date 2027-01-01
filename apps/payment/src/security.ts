import { getProductionAppOrigin } from "@zoeskoul/app-config";
import { accountsStagingOrigins } from "@zoeskoul/app-config/accounts";
import { checkPayment, checkAccounts } from "./staging";
import { generation, withAuthority, type Domain } from "@zoeskoul/platform-server/payment/admission";
import { createHash, timingSafeEqual } from "node:crypto";
import { prisma } from "@zoeskoul/db";

export function check(ok: unknown): asserts ok {
  if (!ok) throw Error("PAYMENT_REJECTED");
}
export function mode() {
  const v = process.env.PAYMENT_ENVIRONMENT;
  check(v === "test" || v === "live");
  return v;
}
export function setting(name: string) {
  const v = process.env[name];
  check(v && v.trim() === v);
  return v;
}
export function origin(value: string) {
  check(new URL(value).origin === value && value.startsWith("https://"));
  return value;
}
export function publicOrigin() {
  const host = origin(setting("PAYMENT_PUBLIC_ORIGIN"));
  check(host === (mode() === "live" ? "https://payments.zoeskoul.com" : "https://payments.zoeskoul.test"));
  return host;
}
export function id(value: unknown) {
  check(typeof value === "string" && /^[a-zA-Z0-9_-]{3,191}$/.test(value));
  return value;
}
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export { bounded, unavailable, signedHeaders } from "@zoeskoul/platform-server/payment";
import { signature } from "@zoeskoul/platform-server/payment";
export async function authority(domain: "platform" | "merchant") {
  const row = await prisma.paymentAuthority.findUnique({ where: { domain } });
  check(row?.owner === "payment" && row.environment === mode());
  if (domain === "platform") check(setting("LEARNOIR_STRIPE_SECRET_KEY").startsWith("sk_" + mode() + "_"));
}
export async function limit(scope: string, cap = 60) {
  const bucket = hash(scope + ":" + Math.floor(Date.now() / 60000));
  const result = await prisma.paymentThrottle.upsert({
    where: { bucket },
    create: { bucket, count: 1, expiresAt: new Date(Date.now() + 120000) },
    update: { count: { increment: 1 } },
  });
  check(result.count <= cap);
}

type Caller = "web" | "zoebuild" | "commerce" | "worker";
export function authentic(caller: Caller, req: Request, raw: Uint8Array) {
  const h = req.headers,
    time = Number(h.get("x-time")),
    url = new URL(req.url);
  if (
    h.get("x-service") !== caller ||
    !Number.isSafeInteger(time) ||
    Math.abs(Date.now() - time) > 30000 ||
    !/^[a-f0-9-]{36}$/.test(h.get("x-nonce") ?? "")
  )
    return false;
  return ["", "_PREVIOUS"].some((suffix) => {
    const key = process.env["PAYMENT_KEY_" + caller.toUpperCase() + suffix];
    if (!key || !/^[a-f0-9]{64}$/i.test(key)) return false;
    const expected = signature(key, mode(), req.method, url.pathname + url.search, h, raw);
    return equal(expected, h.get("x-payment-signature") ?? "");
  });
}
export async function authorize(caller: Caller, req: Request, raw: Uint8Array) {
  const start = Date.now();
  const revision = generation(
    new URL(req.url).pathname.startsWith("/internal/platform/") ? "platform" : "merchant",
  );
  if (!revision || req.headers.get("x-payment-generation") !== revision || !authentic(caller, req, raw)) {
    console.warn(JSON.stringify({ event: "payment.denied", caller }));
    return false;
  }
  const result = await prisma.paymentNonce.createMany({
    data: [{ id: req.headers.get("x-nonce")!, expiresAt: new Date(Date.now() + 90000) }],
    skipDuplicates: true,
  });
  console.info(
    JSON.stringify({
      event: result.count ? "payment.authorized" : "payment.replay",
      caller,
      requestId: req.headers.get("x-nonce"),
      elapsedMs: Date.now() - start,
    }),
  );
  return result.count === 1;
}

export function validateRuntime() {
  publicOrigin();
  const db = new URL(setting("DATABASE_URL"));
  const testing = mode() === "test";
  const website = testing ? accountsStagingOrigins.website : getProductionAppOrigin("website");
  const builder = testing ? accountsStagingOrigins.builder : getProductionAppOrigin("zoebuild");
  // Shared Web subscription handlers enforce APP_ORIGIN in production.
  check(
    process.env.APP_ORIGIN === website &&
      process.env.NEXT_PUBLIC_WEBSITE_ORIGIN === website &&
      process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN === builder,
  );
  check(!process.env.PAYMENT_DELEGATION && !process.env.PAYMENT_STORE_DELEGATION);
  // Only synthetic loopback fixtures with a dedicated database and login are exempt from hosted policy.
  if (
    testing &&
    db.hostname === "127.0.0.1" &&
    (db.username === "v18runtime" || (process.env.NODE_ENV === "test" && db.username === "v18local")) &&
    db.pathname === "/payment_v18" &&
    db.port &&
    !db.search &&
    !db.hash &&
    setting("PAYMENT_DATABASE") === "payment_v18"
  )
    return;
  check(
    db.username === "zoeskoul_payment" && db.pathname === "/zoeskoul" && db.password && !db.search && !db.hash,
  );
  check(setting("PAYMENT_DATABASE") === "zoeskoul" && setting("PAYMENT_RUNTIME") === "canonical");
  if (testing) {
    checkPayment(process.env, checkAccounts(process.env));
    check(setting("ZOEBUILD_BILLING_ENVIRONMENT") === "staging");
  } else {
    check(
      setting("ZOESKOUL_ACCOUNTS_CENTRAL_PROD") === "true" &&
        process.env.ZOESKOUL_ACCOUNTS_CENTRAL_STAGING !== "true",
    );
    check(setting("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID") === setting("PAYMENT_DB_SYSTEM_ID"));
    check(setting("ZOESKOUL_ACCOUNTS_ORIGIN") === "https://accounts.zoeskoul.com");
  }
  check(!process.env.PAYMENT_NATCASH_MODE);
  for (const key of ["STRIPE", "SQUARE", "MONCASH"]) {
    const value = process.env["PAYMENT_" + key + "_MODE"];
    check(!value || value === mode());
  }
}
export function paymentWork<T>(domain: Domain, work: () => Promise<T>) {
  validateRuntime();
  return withAuthority(domain, "payment", async () => {
    await authority(domain);
    return work();
  });
}
