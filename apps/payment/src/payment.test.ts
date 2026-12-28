import { randomUUID, createHmac } from "node:crypto";
import { vi } from "vitest";
import { signedEvent } from "./merchant/events";
import { authentic, bounded, publicOrigin } from "./security";
import { sendPayment } from "@zoeskoul/platform-server/payment";
import { seal, open } from "./merchant/connections";
import {
  enabled,
  htg,
  monCheckout,
  monToken,
  monVerify,
  squareToken,
  stripe,
  authorizeUrl,
  callback,
} from "./merchant/providers";
import { requiredSquareSandboxScopes } from "./merchant/square-sandbox-payment-scope";

beforeEach(() => {
  vi.stubEnv("PAYMENT_PLATFORM_GENERATION", "4");
  vi.stubEnv("PAYMENT_MERCHANT_GENERATION", "2");
  vi.stubEnv("PAYMENT_ENVIRONMENT", "test");
  vi.stubEnv("PAYMENT_PUBLIC_ORIGIN", "https://payments.zoeskoul.test");
  vi.stubEnv("PAYMENT_INTERNAL_ORIGIN", "https://payment.internal");
  vi.stubEnv("PAYMENT_KEY_WEB", "ef".repeat(32));
  vi.stubEnv("PAYMENT_KEY_ZOEBUILD", "fa".repeat(32));
  vi.stubEnv("PAYMENT_SQUARE_APP_ID", "sandbox-test");
  vi.stubEnv("NEXT_PUBLIC_ZOEBUILD_ORIGIN", "https://zoebuild.test");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
test.each(["web", "zoebuild"] as const)(
  "signed %s delegation binds method, service, audience, cookie, query, mode and body",
  async (caller) => {
    const path = "/internal/platform/" + caller + "/billing/checkout";
    const req = new Request("https://source.example/billing/checkout?attempt=1", {
      method: "POST",
      headers: { cookie: "account=opaque", "x-user": "forged" },
      body: "{}",
    });
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      const r = new Request(url, init),
        body = await bounded(r);
      expect(authentic(caller, r, body)).toBe(true);
      expect(r.headers.has("x-user")).toBe(false);
      expect(authentic(caller === "web" ? "zoebuild" : "web", r, body)).toBe(false);
      expect(authentic(caller, r, Buffer.from("x"))).toBe(false);
      expect(authentic(caller, new Request(url + "1", { headers: r.headers, method: r.method }), body)).toBe(
        false,
      );
      vi.stubEnv("PAYMENT_ENVIRONMENT", "live");
      expect(authentic(caller, r, body)).toBe(false);
      vi.stubEnv("PAYMENT_ENVIRONMENT", "test");
      r.headers.set("x-payment-generation", "3");
      expect(authentic(caller, r, body)).toBe(false);
      r.headers.set("x-payment-generation", "4");
      r.headers.delete("cookie");
      expect(authentic(caller, r, body)).toBe(false);
      return Response.json({ code: "DENIED" }, { status: 403 });
    });
    vi.stubGlobal("fetch", fetcher);
    expect((await sendPayment(caller, path, req)).status).toBe(403);
    expect(fetcher).toHaveBeenCalledOnce();
  },
);
test("no live preview, unsupported NatCash, foreign origins or oversized requests", async () => {
  expect(() => enabled("natcash")).toThrow();
  expect(() => enabled("square")).toThrow();
  vi.stubEnv("PAYMENT_ENVIRONMENT", "live");
  expect(() => publicOrigin()).toThrow();
  await expect(bounded(new Request("https://test", { method: "POST", body: "1234" }), 3)).rejects.toThrow();
});
test("envelope binds context and key version, still readable during rotation", () => {
  vi.stubEnv("PAYMENT_VAULT_ACTIVE", "blue");
  vi.stubEnv("PAYMENT_VAULT_blue", "10".repeat(32));
  const v = seal({ access: "test-access" }, "tenant-a:test");
  vi.stubEnv("PAYMENT_VAULT_ACTIVE", "green");
  vi.stubEnv("PAYMENT_VAULT_green", "11".repeat(32));
  expect(open(v, "tenant-a:test")).toEqual({ access: "test-access" });
  expect(() => open(v, "tenant-a:live")).toThrow();
  expect(() => open({ ...v, keyId: "green" }, "tenant-a:test")).toThrow();
});
test("Square PKCE redirect contains challenge only and token introspection is required", async () => {
  const verifier = randomUUID();
  const u = new URL(authorizeUrl("square", "state", callback("square"), verifier));
  expect(u.searchParams.get("code_challenge")).toHaveLength(43);
  expect(u.href).not.toContain(verifier);
  const seller = "seller_123";
  const f = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        access_token: "test_access",
        refresh_token: "test_refresh",
        merchant_id: seller,
        token_type: "bearer",
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ scopes: requiredSquareSandboxScopes, merchant_id: seller, client_id: "sandbox-test" }),
    )
    .mockResolvedValueOnce(
      Response.json({
        locations: [{ id: "loc_1", status: "ACTIVE", currency: "USD", country: "US", merchant_id: seller }],
      }),
    );
  vi.stubGlobal("fetch", f);
  const result = await squareToken({ code: "code", code_verifier: verifier, redirect_uri: callback("square") });
  expect(result.locations).toEqual(["loc_1"]);
  expect(JSON.parse(f.mock.calls[0][1].body)).toMatchObject({ code_verifier: verifier });
});
test("Square verification binds exact notification URL and raw payload", () => {
  const body = Buffer.from(
    JSON.stringify({
      event_id: "evt_1",
      merchant_id: "seller_1",
      type: "payment.updated",
      data: { object: { payment: { order_id: "order_1" } } },
    }),
  );
  vi.stubEnv("PAYMENT_SQUARE_WEBHOOK_KEY", "square-test-signing");
  const signature = createHmac("sha256", "square-test-signing")
    .update(publicOrigin() + "/webhooks/merchant/square")
    .update(body)
    .digest("base64");
  const h = new Headers({ "x-square-hmacsha256-signature": signature });
  expect(signedEvent("square", body, h)).toMatchObject({ accountRef: "seller_1", objectRef: "order_1" });
  expect(() => signedEvent("square", Buffer.concat([body, Buffer.from(" ")]), h)).toThrow();
});
test("Stripe Connect uses its own signing secret, account and mode", () => {
  vi.stubEnv("PAYMENT_CONNECT_KEY", "sk_test_synthetic");
  vi.stubEnv("PAYMENT_CONNECT_WEBHOOK_SECRET", "whsec_synthetic");
  const payload = JSON.stringify({
    id: "evt_1",
    type: "checkout.session.completed",
    livemode: false,
    account: "acct_123",
    data: { object: { id: "cs_test_1" } },
  });
  const signature = stripe().webhooks.generateTestHeaderString({ payload, secret: "whsec_synthetic" });
  const h = new Headers({ "stripe-signature": signature });
  expect(signedEvent("stripe", Buffer.from(payload), h)).toMatchObject({
    kind: "session",
    accountRef: "acct_123",
  });
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_synthetic");
  expect(() => signedEvent("stripe", Buffer.from(payload), h)).toThrow();
});
test("MonCash HTG, auth, create and both retrieval paths require matching evidence", async () => {
  expect(htg(1)).toBe("0.01");
  expect(htg(2147483647)).toBe("21474836.47");
  expect(() => htg(1.001)).toThrow();
  const payment = { reference: "ord_abc", cost: 10.01, message: "successful", transaction_id: "123456" };
  const f = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "synthetic", expires_in: 59, token_type: "bearer" }))
    .mockResolvedValueOnce(Response.json({ mode: "sandbox", status: 202, payment_token: { token: "checkout" } }))
    .mockImplementation(async () => Response.json({ status: 200, payment }));
  vi.stubGlobal("fetch", f);
  await monToken({ client: "merchant", secret: "synthetic" });
  expect(f.mock.calls[0][1].headers.Authorization).toMatch(/^Basic /);
  expect(await monCheckout("synthetic", "ord_abc", 1001)).toContain("/Payment/Redirect?token=checkout");
  expect(f.mock.calls[1][1].body).toContain('"amount":10.01');
  expect(await monVerify("synthetic", "ord_abc", 1001)).toBe("123456");
  expect(await monVerify("synthetic", "ord_abc", 1001, "123456")).toBe("123456");
  expect(f.mock.calls[2][0]).toMatch(/RetrieveOrderPayment$/);
  expect(f.mock.calls[3][0]).toMatch(/RetrieveTransactionPayment$/);
  await expect(monVerify("synthetic", "foreign", 1001)).rejects.toThrow();
  await expect(monVerify("synthetic", "ord_abc", 1002)).rejects.toThrow();
  await expect(monVerify("synthetic", "ord_abc", 1001, "654321")).rejects.toThrow();
});
