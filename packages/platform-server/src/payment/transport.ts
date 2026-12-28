import { generation, withAuthority } from "@zoeskoul/platform-server/payment/admission";
import { createHmac, randomUUID } from "node:crypto";
import { prisma } from "../prisma";
export const signedHeaders = [
  "cookie",
  "authorization",
  "origin",
  "referer",
  "content-type",
  "stripe-signature",
  "sec-fetch-site",
] as const;
export function signature(key: string, mode: string, method: string, path: string, h: Headers, raw: Uint8Array) {
  if (!/^[a-f0-9]{64}$/i.test(key)) throw Error("PAYMENT_KEY");
  const meta = [
    "payment.v2",
    mode,
    method,
    path,
    ...["x-service", "x-nonce", "x-time", "x-payment-generation", ...signedHeaders].map((f) => h.get(f)),
  ];
  return createHmac("sha256", Buffer.from(key, "hex")).update(JSON.stringify(meta)).update(raw).digest("hex");
}
export async function bounded(req: Request, max = 65536) {
  const reader = req.body?.getReader(),
    parts: Uint8Array[] = [];
  let size = 0;
  if (reader)
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        throw Error("PAYMENT_BODY");
      }
      parts.push(value);
    }
  return Buffer.concat(parts);
}
export function unavailable() {
  return Response.json({ code: "PAYMENT_UNAVAILABLE" }, { status: 503, headers: { "cache-control": "no-store" } });
}

export async function sendPayment(caller: "web" | "zoebuild" | "commerce" | "worker", path: string, req: Request) {
  const origin = process.env.PAYMENT_INTERNAL_ORIGIN;
  const mode = process.env.PAYMENT_ENVIRONMENT;
  if (
    !origin?.startsWith("https://") ||
    new URL(origin).origin !== origin ||
    !/^\/internal\/[a-z0-9/-]+$/.test(path) ||
    (mode !== "test" && mode !== "live")
  )
    throw Error("PAYMENT_CONFIG");
  const revision = generation(path.startsWith("/internal/platform/") ? "platform" : "merchant");
  if (!/^[1-9][0-9]{0,9}$/.test(revision)) throw Error("PAYMENT_CONFIG");
  const h = new Headers({
    "x-payment-generation": revision,
    "x-service": caller,
    "x-nonce": randomUUID(),
    "x-time": String(Date.now()),
  });
  for (const f of signedHeaders) if (req.headers.has(f)) h.set(f, req.headers.get(f)!);
  const raw = await bounded(req, path.endsWith("stripe/webhook") ? 1048576 : 65536);
  const target = path + new URL(req.url).search;
  h.set(
    "x-payment-signature",
    signature(process.env["PAYMENT_KEY_" + caller.toUpperCase()] ?? "", mode, req.method, target, h, raw),
  );
  const result = await fetch(origin + target, {
    method: req.method,
    headers: h,
    body: req.method === "GET" ? undefined : new Uint8Array(raw),
    signal: AbortSignal.timeout(20000),
    cache: "no-store",
    redirect: "manual",
  });
  const headers = new Headers({ "cache-control": "private, no-store" });
  for (const f of [
    "content-type",
    "location",
    "access-control-allow-origin",
    "access-control-allow-credentials",
    "vary",
    "retry-after",
    "x-request-id",
  ])
    if (result.headers.has(f)) headers.set(f, result.headers.get(f)!);
  for (const c of result.headers.getSetCookie()) headers.append("set-cookie", c);
  return new Response(result.body, { status: result.status, headers });
}

/** Undefined means legacy authority. Once enrolled, outages never fall back to a second writer. */
export async function delegateBilling(caller: "web" | "zoebuild", path: string, req?: Request) {
  if (!process.env.PAYMENT_DELEGATION) return;
  try {
    if (process.env.PAYMENT_DELEGATION !== "fenced" || !req) return unavailable();
    const row = await prisma.paymentAuthority.findUnique({ where: { domain: "platform" } });
    if (!row || row.environment !== process.env.PAYMENT_ENVIRONMENT) return unavailable();
    if (row.owner === "legacy") return;
    if (row.owner !== "payment") return unavailable();
    return await sendPayment(caller, "/internal/platform/" + caller + "/" + path, req);
  } catch {
    return unavailable();
  }
}

/** Hold the legacy admission until work completes. Remote failure is terminal. */
export async function platformRoute(
  caller: "web" | "zoebuild",
  path: string,
  req: Request | undefined,
  local: () => Promise<Response>,
  target?: URL,
) {
  try {
    return await withAuthority("platform", "product", async (owner) => {
      if (owner === "legacy") return local();
      if (owner !== "delegate" || !req) return unavailable();
      const request = target ? new Request(target, req) : req;
      return sendPayment(caller, "/internal/platform/" + caller + "/" + path, request);
    });
  } catch {
    return unavailable();
  }
}
