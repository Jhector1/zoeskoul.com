import { vi } from "vitest";
import { columns, plan } from "./history";
const mapping = {
  org: {
    ownerId: "owner",
    environment: "test" as const,
    stores: ["store"],
    identities: ["user"],
    accounts: { square: ["seller"] },
  },
};
const values: Record<string, string | number | null> = {
  organizationId: "org",
  userId: "user",
  storeId: "store",
  orderId: "Order",
  connectionId: "IntegrationConnection",
  checkoutAttemptId: "CheckoutAttempt",
  paymentId: "Payment",
  provider: "square",
  providerAccount: "seller",
  accountRef: "seller",
  merchantId: "seller",
  environment: "SANDBOX",
  paymentEnvironment: "SANDBOX",
  leaseId: null,
  refreshLeaseId: null,
  status: "SUCCEEDED",
  totalMinor: 3,
  attempts: 1,
  runCount: 0,
};
function fixture() {
  return (Object.keys(columns) as (keyof typeof columns)[]).map((kind) => ({
    kind,
    payload: Object.fromEntries(
      columns[kind]
        .split(" ")
        .map((k) => [
          k,
          Object.hasOwn(values, k)
            ? values[k]
            : k === "id"
              ? kind === "Organization"
                ? "org"
                : kind
              : k.endsWith("Minor")
                ? 1
                : /At$|Until$/.test(k)
                  ? "2026-12-15T00:00:00Z"
                  : "fixture",
        ]),
    ),
  }));
}
beforeEach(() => {
  vi.stubEnv("PAYMENT_ENVIRONMENT", "test");
});
afterEach(() => vi.unstubAllEnvs());
test("all 12 projections reconcile independently of line order", () => {
  const data = fixture(),
    batch = plan(data, mapping);
  expect(batch.entries).toHaveLength(12);
  expect(batch.conflicts).toEqual([]);
  expect(plan(data.reverse(), mapping).digest).toBe(batch.digest);
  expect(plan(data, {}).conflicts.length).toBeGreaterThan(0);
  expect(plan([...data, data[0]], mapping).conflicts.length).toBeGreaterThan(0);
});
test.each([
  ["Payment", "providerAccount", "other"],
  ["Payment", "orderId", "missing"],
  ["PaymentRefund", "amountMinor", 2],
  ["MerchantProviderCredential", "encryptedAccess", "never"],
  ["CheckoutAttempt", "storeId", "other"],
  ["IntegrationConnection", "paymentEnvironment", "LIVE"],
  ["SquareSandboxCheckoutRecovery", "leaseId", "running"],
])("refuses %s %s", (kind, key, value) => {
  const rows = fixture();
  rows.find((r) => r.kind === kind)!.payload[String(key)] = value;
  const { conflicts } = plan(rows, mapping);
  expect(conflicts.length).toBeGreaterThan(0);
  expect(JSON.stringify(conflicts)).not.toContain("never");
});

test("reconciles partial refund totals and preserves failed journal records", () => {
  const rows = fixture();
  const original = rows.find((r) => r.kind === "PaymentRefund")!;
  const second = { ...original, payload: { ...original.payload, id: "second", providerRefundId: "refund2" } };
  expect(plan([...rows, second], mapping).conflicts).toHaveLength(1);
  expect(plan([second, ...rows], mapping).conflicts).toHaveLength(1);
  for (const status of ["PENDING", "CANCELED", "FAILED"]) {
    expect(plan([...rows, { ...second, payload: { ...second.payload, status } }], mapping).conflicts).toEqual([]);
  }
  rows.find((r) => r.kind === "Payment")!.payload.amountMinor = 2;
  expect(plan([...rows, second], mapping).conflicts).toEqual([]);
});
