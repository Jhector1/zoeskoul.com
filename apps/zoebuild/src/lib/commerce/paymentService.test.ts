import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prepareStripeCommercePayments } from "./stripeCommerceCheckout";
import { prepareStripeCommercePaymentReconciliation } from "./stripeCommerceReconciliation";
import { storeDelegated, storeWebhook } from "./paymentService";
import type { BuildSecretStore } from "@zoeskoul/platform-server/security/buildSecretStore";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("@zoeskoul/db", () => ({
  prisma: {
    $queryRaw: async (sql: TemplateStringsArray, ...args: string[]) => {
      if (sql.join("").includes("payment_leave")) return [{ released: true }];
      const row = await findUnique();
      if (!row || row.environment !== args[3] || row.owner === "frozen") throw Error("STORE_PAYMENT_FENCED");
      return [{ owner: row.owner === "payment" ? "delegate" : "legacy" }];
    },
  },
}));

const read = vi.fn();
const input = {
  buildProjectId: "demo_project",
  environment: "test" as const,
  connection: {
    id: "connection_1",
    externalAccountRef: "acct_abc",
    credentialsSecretRef: "secret_ref",
    webhookSecretRef: "webhook_ref",
    config: null,
  },
  secretStore: { read } as unknown as BuildSecretStore,
};
const order = {
  id: "order_1",
  cartId: "cart_1",
  currency: "USD",
  subtotalMinor: 1500,
  totalMinor: 1500,
  discountMinor: 0,
  taxMinor: 0,
  shippingMinor: 0,
  paymentProvider: "stripe",
  paymentEnvironment: "test" as const,
  paymentProviderRef: null,
  checkoutExpiresAt: new Date(Date.now() + 1800000),
  items: [],
};
const request = {
  orderId: order.id,
  idempotencyKey: order.id,
  currency: order.currency,
  amountMinor: order.totalMinor,
};
beforeEach(() => {
  vi.stubEnv("PAYMENT_MERCHANT_GENERATION", "2");
  vi.stubEnv("PAYMENT_STORE_DELEGATION", "fenced");
  vi.stubEnv("PAYMENT_ENVIRONMENT", "test");
  vi.stubEnv("PAYMENT_KEY_ZOEBUILD", "ee".repeat(32));
  vi.stubEnv("PAYMENT_INTERNAL_ORIGIN", "https://pay.internal");
  findUnique.mockResolvedValue({ environment: "test", owner: "payment" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it("leaves the original provider in charge by default and blocks frozen and mismatched requests", async () => {
  vi.stubEnv("PAYMENT_STORE_DELEGATION", undefined);
  findUnique.mockResolvedValueOnce({ owner: "legacy", environment: "test" });
  expect(await storeDelegated("test")).toBe(false);
  expect(findUnique).toHaveBeenCalledOnce();
  vi.stubEnv("PAYMENT_STORE_DELEGATION", "fenced");
  findUnique
    .mockResolvedValueOnce({ owner: "legacy", environment: "test" })
    .mockResolvedValueOnce({ owner: "frozen", environment: "test" });
  expect(await storeDelegated("test")).toBe(false);
  await expect(storeDelegated("test")).rejects.toThrow("STORE_PAYMENT_FENCED");
  await expect(storeDelegated("live")).rejects.toThrow("PAYMENT_CONFIG");
});
it("delegates checkout with only order references and refuses fallback on outage", async () => {
  const sent = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        remoteResourceId: "cs_test_1",
        redirectUrl: "https://checkout.stripe.com/c/pay/test",
        expiresAt: order.checkoutExpiresAt,
      }),
    )
    .mockRejectedValueOnce(Error("offline"));
  vi.stubGlobal("fetch", sent);
  const p = (await prepareStripeCommercePayments(input)).forOrder(order);
  await expect(p.createPaymentSession({ ...request, amountMinor: 2 })).rejects.toThrow("STORE_ORDER_MISMATCH");
  expect((await p.createPaymentSession(request)).remoteResourceId).toBe("cs_test_1");
  const [url, init] = sent.mock.calls[0];
  expect(url).toBe("https://pay.internal/internal/store");
  expect(JSON.parse(Buffer.from(init.body).toString())).toEqual({
    projectId: "demo_project",
    environment: "test",
    connectionId: "connection_1",
    orderId: order.id,
    action: "checkout",
  });
  await expect(p.createPaymentSession(request)).rejects.toThrow("offline");
  expect(read).not.toHaveBeenCalled();
});
it("binds inspection and expiration to the order session", async () => {
  const sent = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ remoteResourceId: "cs_test_1", state: "pending" }))
    .mockResolvedValueOnce(Response.json({ remoteResourceId: "cs_test_1", state: "expired" }));
  vi.stubGlobal("fetch", sent);
  const p = (await prepareStripeCommercePaymentReconciliation(input)).forOrder({
    ...order,
    createdAt: new Date(),
    paymentProviderRef: "cs_test_1",
    paymentProvider: "stripe",
  });
  await expect(p.inspectPayment!("cs_other")).rejects.toThrow();
  expect((await p.inspectPayment!("cs_test_1")).state).toBe("pending");
  expect((await p.cancelPayment!("cs_test_1")).state).toBe("expired");
  expect(read).not.toHaveBeenCalled();
  expect(sent).toHaveBeenCalledTimes(2);
});
it("retains the exact Stripe payload and signature while dropping browser credentials", async () => {
  const sent = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", sent);
  const body = ' { "type" : "fixture" }\n';
  await storeWebhook(
    new Request("https://builder.example", {
      method: "POST",
      body,
      headers: { "stripe-signature": "fixture", cookie: "ignore=me" },
    }),
    "demo_project",
    "test",
  );
  const [url, init] = sent.mock.calls[0];
  expect(url).toBe("https://pay.internal/internal/store/stripe/webhook?projectId=demo_project&environment=test");
  expect(Buffer.from(init.body).toString()).toBe(body);
  expect(init.headers.get("stripe-signature")).toBe("fixture");
  expect(init.headers.has("cookie")).toBe(false);
});
