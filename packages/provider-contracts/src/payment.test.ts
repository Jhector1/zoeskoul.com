import { expect, it, vi } from "vitest";
import { commercePayments, paymentProviders } from "./index";

const target = { projectId: "project", deploymentId: "deployment", storeId: "store" };
const event = {
  environment: "test",
  storeId: "store",
  connectionId: "account",
  paymentId: "payment",
  orderId: "order",
  version: 1,
  id: "payment_1",
  amountMinor: 100,
  currency: "USD",
  state: "succeeded",
};
it.each([
  { storeId: "other" },
  { environment: "live" },
  { connectionId: "other" },
  { version: 2 },
  { amountMinor: 1.3 },
  { currency: "usd" },
])("blocks mismatched notification %o before delivery or acknowledgment", async (change) => {
  const commit = vi.fn();
  const send = vi.fn(async () => Response.json([{ ...event, ...change }]));
  await expect(commercePayments(target, "test", send).synchronize("account", commit)).rejects.toThrow(
    "PAYMENT_NOTIFICATION_MISMATCH",
  );
  expect(commit).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
});
it("prevents credential-bearing redirects and rechecks order identity", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...event, state: "pending", url: "https://user:pass@example.com" }))
    .mockResolvedValueOnce(Response.json({ ...event, orderId: "unrelated" }));
  const client = commercePayments(target, "test", send);
  await expect(client.checkout("order", "account")).rejects.toThrow("COMMERCE_REDIRECT_INVALID");
  await expect(client.status("order", "account")).rejects.toThrow("COMMERCE_ORDER_MISMATCH");
});
it("keeps unavailable capabilities disabled", () => {
  expect(paymentProviders.natcash.methods).toHaveLength(0);
  expect(paymentProviders.natcash.authorization).toBe("blocked");
  expect(paymentProviders.moncash.refund).toBe(false);
  for (const provider of Object.values(paymentProviders)) {
    expect(provider.marketplace || provider.settlement || provider.recurring).toBe(false);
  }
});
