import { prisma } from "@zoeskoul/db";
import { hash, id, mode, setting, check } from "../security";

export const columns = {
  Organization: "id createdAt updatedAt",
  MerchantOnboardingClaim: "userId organizationId createdAt",
  IntegrationConnection:
    "id organizationId provider accountRef status paymentEnvironment verifiedAt createdAt updatedAt",
  MerchantProviderCredential: "id organizationId connectionId expiresAt refreshLeaseId createdAt updatedAt",
  Order:
    "id organizationId storeId status currency subtotalMinor taxMinor shippingMinor totalMinor createdAt updatedAt",
  Payment:
    "id organizationId orderId provider providerAccount providerPaymentId amountMinor currency status createdAt",
  PaymentRefund:
    "id organizationId paymentId provider providerAccount providerRefundId providerChargeId amountMinor currency status createdAt updatedAt",
  ProviderEvent: "id organizationId provider providerEventId receivedAt status attempts processedAt failureCode",
  CheckoutAttempt:
    "id organizationId storeId orderId connectionId idempotencyKeyHash requestFingerprint status expiresAt providerSessionId createdAt updatedAt",
  ExternalCommerceCheckout:
    "id organizationId storeId connectionId provider environment merchantId locationId attemptKeyHash requestFingerprint currency subtotalMinor taxMinor shippingMinor totalMinor status providerPaymentLinkId providerOrderId verifiedProviderPaymentId createdAt updatedAt",
  SquareSandboxCheckoutBinding:
    "id organizationId storeId checkoutAttemptId orderId connectionId merchantId locationId paymentLinkId squareOrderId verifiedPaymentId amountMinor currency requestFingerprint createdAt",
  SquareSandboxCheckoutRecovery:
    "id organizationId storeId checkoutAttemptId phase lastReason paymentId runCount nextAttemptAt leaseId leaseUntil retirementIntentAt retirementReturnedAt postDeleteEvidenceAt createdAt updatedAt",
} as const;
type Payload = Record<string, string | number | null>;
type Mapping = Record<
  string,
  {
    ownerId: string;
    environment: "test" | "live";
    stores: string[];
    identities: string[];
    accounts: Record<string, string[]>;
  }
>;
type Row = { kind: keyof typeof columns; payload: Payload };
const canonical = (data: object) =>
  JSON.stringify(Object.entries(data).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
function envelope({ kind, payload: p }: Row, mapping: Mapping) {
  check(
    Object.hasOwn(columns, kind) &&
      p &&
      Object.keys(p).sort().join(" ") === columns[kind].split(" ").sort().join(" "),
  );
  for (const [key, value] of Object.entries(p)) {
    if (value === null) {
      check(
        [
          "verifiedAt",
          "refreshLeaseId",
          "processedAt",
          "failureCode",
          "providerSessionId",
          "providerPaymentLinkId",
          "providerOrderId",
          "verifiedProviderPaymentId",
          "verifiedPaymentId",
          "lastReason",
          "leaseId",
          "leaseUntil",
          "retirementIntentAt",
          "retirementReturnedAt",
          "postDeleteEvidenceAt",
        ].includes(key) ||
          (kind === "SquareSandboxCheckoutRecovery" && key === "paymentId"),
      );
    } else if (/Minor$|^attempts$|^runCount$/.test(key))
      check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
    else if (key.endsWith("At") || key === "leaseUntil")
      check(typeof value === "string" && Number.isFinite(Date.parse(value)));
    else
      check(
        typeof value === "string" &&
          /^[A-Za-z0-9_.:/+-]{1,256}$/.test(value) &&
          !/^(sk_|rk_|whsec_|sq0)/i.test(value),
      );
  }
  const reference = id(p.id ?? p.userId),
    organizationId = id(kind === "Organization" ? reference : p.organizationId);
  check(Object.hasOwn(mapping, organizationId));
  const m = mapping[organizationId],
    ownerId = id(m.ownerId),
    environment = mode();
  check(m.environment === environment);
  if (p.storeId) check(m.stores.includes(id(p.storeId)));
  if (p.userId) check(m.identities.includes(id(p.userId)));
  if (p.provider) {
    const provider = id(p.provider);
    check(Object.hasOwn(m.accounts, provider));
    const account = p.providerAccount ?? p.accountRef ?? p.merchantId;
    if (account) check(m.accounts[provider].includes(String(account)));
  }
  if (p.paymentEnvironment || p.environment)
    check((p.paymentEnvironment ?? p.environment) === (environment === "test" ? "SANDBOX" : "LIVE"));
  if (kind.startsWith("SquareSandbox")) check(environment === "test");
  check(!p.leaseId && !p.refreshLeaseId);
  if (p.totalMinor != null)
    check(p.totalMinor === Number(p.subtotalMinor) + Number(p.taxMinor) + Number(p.shippingMinor));
  const meta = { source: "zileCommerce", kind, reference, organizationId, ownerId, environment } as const;
  return { ...meta, payload: p, digest: hash(canonical(meta) + canonical(p)) };
}
type Entry = ReturnType<typeof envelope>;
export function plan(rows: Row[], mapping: Mapping) {
  check(rows.length > 0);
  const index = new Map<string, Entry>(),
    seen = new Set<string>(),
    conflicts: { line: number; reason: string }[] = [];
  const unique = (...key: unknown[]) => {
    const k = JSON.stringify(key);
    check(!seen.has(k));
    seen.add(k);
  };
  rows.forEach((row, i) => {
    try {
      const item = envelope(row, mapping),
        p = item.payload;
      const key = item.kind + "/" + item.reference;
      check(!index.has(key));
      for (const field of [
        "providerPaymentId",
        "providerRefundId",
        "providerEventId",
        "providerSessionId",
        "providerPaymentLinkId",
        "accountRef",
      ]) {
        if (p[field]) unique(field, p.provider, p.providerAccount, p[field]);
      }
      index.set(key, item);
    } catch {
      conflicts.push({ line: i + 1, reason: "invalid, duplicate or unmapped source" });
    }
  });
  const successfulRefunds = new Map<string, number>();
  rows.forEach((input, i) => {
    try {
      const { kind, payload: p } = input;
      const row = index.get(kind + "/" + (p.id ?? p.userId));
      check(row);
      const parent = (type: string, ref: unknown) => {
        const value = index.get(type + "/" + ref);
        check(value && value.organizationId === row.organizationId);
        for (const key of ["storeId", "currency", "provider", "providerAccount", "connectionId", "orderId"]) {
          if (p[key] && value.payload[key]) check(value.payload[key] === p[key]);
        }
        return value.payload;
      };
      parent("Organization", row.organizationId);
      if (p.orderId) parent("Order", p.orderId);
      if (p.checkoutAttemptId) parent("CheckoutAttempt", p.checkoutAttemptId);
      if (kind === "PaymentRefund") {
        const payment = parent("Payment", p.paymentId);
        const amount = Number(p.amountMinor);
        check(amount <= Number(payment.amountMinor));
        check(["SUCCEEDED", "PENDING", "FAILED", "CANCELED"].includes(String(p.status)));
        // The source journal counts only successful refunds against the paid amount.
        if (p.status === "SUCCEEDED") {
          const key = String(p.paymentId);
          const total = (successfulRefunds.get(key) ?? 0) + amount;
          check(Number.isSafeInteger(total) && total <= Number(payment.amountMinor));
          successfulRefunds.set(key, total);
        }
      }
      if (p.connectionId) {
        const c = parent("IntegrationConnection", p.connectionId);
        if (p.merchantId) check(p.merchantId === c.accountRef);
        if (kind.startsWith("SquareSandbox")) check(c.provider === "square");
      }
    } catch {
      conflicts.push({ line: i + 1, reason: "broken or conflicting reference" });
    }
  });
  const entries = Array.from(index.values()).sort((a, b) =>
    a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0,
  );
  return { entries, conflicts, digest: hash(entries.map((e) => e.digest).join("\n")) };
}
export async function reconcile(batch: ReturnType<typeof plan>, approvedDigest?: string) {
  check(!batch.conflicts.length && (!approvedDigest || approvedDigest === batch.digest));
  const apply = approvedDigest === batch.digest;
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT public.payment_import_gate(${mode()},${setting("PAYMENT_DB_SYSTEM_ID")},
    ${setting("PAYMENT_DATABASE")},${setting("PAYMENT_MERCHANT_GENERATION")})`;
      const conflicts: string[] = [],
        pending: Entry[] = [];
      const verify = async (e: Entry) => {
        const { source, kind, reference } = e;
        const old = await tx.paymentArchive.findUnique({
          where: { source_kind_reference: { source, kind, reference } },
        });
        if (!old) return false;
        if (
          old.digest !== e.digest ||
          old.ownerId !== e.ownerId ||
          old.organizationId !== e.organizationId ||
          old.environment !== e.environment ||
          canonical(old.payload as Payload) !== canonical(e.payload)
        )
          conflicts.push(e.digest);
        return true;
      };
      const owners = new Set(batch.entries.map((e) => e.ownerId));
      for (const owner of owners)
        if (!(await tx.user.findUnique({ where: { id: owner }, select: { id: true } })))
          conflicts.push(hash(owner));
      for (const e of batch.entries) if (!(await verify(e))) pending.push(e);
      if (!conflicts.length && apply && pending.length) {
        await tx.paymentArchive.createMany({ data: pending });
        for (const e of pending) check(await verify(e));
        check(!conflicts.length);
      }
      return {
        digest: batch.digest,
        conflicts,
        unchanged: batch.entries.length - pending.length,
        pending: pending.length,
        inserted: conflicts.length || !apply ? 0 : pending.length,
      };
    },
    { timeout: 120000, isolationLevel: "ReadCommitted" },
  );
}
