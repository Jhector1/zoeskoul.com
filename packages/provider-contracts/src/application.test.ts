import { describe, it, expect, vi } from "vitest";
import {
  applicationPayments,
  fulfillPayment,
  paymentServer,
  signApplication,
  verifyApplication,
  type ApplicationScope,
} from "./application";
import { platformOperation } from "./platform";
const scope: ApplicationScope = {
  applicationId: "app",
  tenantId: "tenant",
  connectionId: "seller",
  projectId: "project",
  deploymentId: "release",
  storeId: "store",
  environment: "live",
  generation: "2",
};
const key = "a".repeat(64),
  eventKey = "b".repeat(64);
const e = {
  id: "pay_1",
  storeId: "store",
  connectionId: "seller",
  paymentId: "pay",
  orderId: "ord",
  version: 1,
  amountMinor: 500,
  currency: "USD",
  state: "succeeded",
  environment: "live",
  createdAt: new Date().toISOString(),
};
describe("versioned payment boundaries", () => {
  it("rejects scope extensions and uncommitted fulfillment", async () => {
    const extended = { ...scope, secret: "private" };
    expect(() => applicationPayments(extended, key)).toThrow("PAYMENT_SCOPE");
    const raw = JSON.stringify({ scope, event: e });
    await expect(
      fulfillPayment(
        scope,
        eventKey,
        raw,
        await signApplication("event", scope, raw, eventKey),
        async () => {},
      ),
    ).rejects.toThrow("PAYMENT_TRANSACTION");
  });
  it.each([
    "applicationId",
    "tenantId",
    "connectionId",
    "projectId",
    "deploymentId",
    "storeId",
    "environment",
    "generation",
  ])("binds %s", async (field) => {
    const h = await signApplication("command", scope, "{}", key);
    const change = field === "environment" ? "test" : field === "generation" ? "3" : "another";
    await expect(verifyApplication("command", { ...scope, [field]: change }, "{}", h, key)).rejects.toThrow();
  });
  it("rejects altered payloads, expired requests and direction confusion", async () => {
    const h = await signApplication("command", scope, "{}", key);
    await expect(verifyApplication("event", scope, "{}", h, key)).rejects.toThrow();
    await expect(verifyApplication("command", scope, "{ }", h, key)).rejects.toThrow();
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(31000);
      await expect(verifyApplication("command", scope, "{}", h, key)).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
  it("refuses foreign methods and platform audiences", () => {
    expect(() => platformOperation("zoebuild", "admin/builder-credit-topups", "POST")).toThrow();
    expect(() => platformOperation("web", "stripe/webhook", "GET")).toThrow();
  });
  it("checks authorization before an order reaches the SDK", async () => {
    const send = vi.fn();
    const server = paymentServer(
      { scope, requestKey: key, eventKey, authorize: async () => false, transaction: vi.fn() },
      send,
    );
    await expect(server.order(new Request("https://fixture.invalid"), "status", "ord")).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects an unsafe redirect", async () => {
    const sdk = applicationPayments(scope, key, async () =>
      Response.json({
        orderId: "ord",
        paymentId: "payment",
        state: "pending",
        url: "http://fixture.invalid/",
      }),
    );
    await expect(sdk.checkout("ord")).rejects.toThrow();
  });
  it.each([{ version: 3 }, { currency: "EUR" }, { amountMinor: 300 }, { paymentId: "other" }])(
    "does not fulfill inconsistent order %j",
    async (mismatch) => {
      const raw = JSON.stringify({ scope, event: e }),
        apply = vi.fn();
      await expect(
        fulfillPayment(scope, eventKey, raw, await signApplication("event", scope, raw, eventKey), (fn) =>
          fn({
            nonce: async () => true,
            order: async () => ({
              currency: "USD",
              version: 0,
              amountMinor: 500,
              paymentId: "pay",
              ...mismatch,
            }),
            seen: async () => false,
            apply,
          }),
        ),
      ).rejects.toThrow();
      expect(apply).not.toHaveBeenCalled();
    },
  );
});
