import type { Prisma, PrismaClient } from "@zoeskoul/db";

type Tx = Prisma.TransactionClient;
function valid(value: string, prefix: string) {
  return typeof value === "string" && value.length <= 160 && value.length > prefix.length &&
    value.startsWith(prefix) && /^[A-Za-z0-9_]+$/.test(value);
}

/** Same transaction-scoped lock for verified risk observation and subscription
 * fulfillment. ReadCommitted is required so a waiter sees the committed marker.
 * Hash collisions only serialize unrelated payments; the row lookup uses the
 * full provider identity. No session-level lock or external call in this lock. */
async function lockPayment(tx: Tx, paymentIntentId: string) {
  if (!valid(paymentIntentId, "pi_")) throw Error("BUILDER_PAYMENT_RISK_ID_INVALID");
  const key = `zoebuild:builder-payment-risk:v1:${paymentIntentId}`;
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 0::bigint))`;
}

/** Called only after signed event handling and independent provider verification.
 * Record the first risk even without a local lot. No user ownership is inferred,
 * no credits are granted or reversed, and unrelated-product routing is unchanged.
 * The existing funded-lot handler still owns wallet freeze and storage revocation. */
export async function recordVerifiedBuilderPaymentRisk(input: Readonly<{
  client: PrismaClient; paymentIntentId: string; chargeId: string;
  stripeEventId: string; kind: "refund" | "dispute";
}>) {
  const {client, paymentIntentId, chargeId, stripeEventId, kind} = input;
  if (!valid(paymentIntentId, "pi_") || !valid(chargeId, "ch_") || !valid(stripeEventId, "evt_") ||
      (kind !== "refund" && kind !== "dispute")) throw Error("BUILDER_PAYMENT_RISK_ID_INVALID");
  return client.$transaction(async tx => {
    await lockPayment(tx, paymentIntentId);
    const result = await tx.platformBuilderPaymentRiskBarrier.createMany({
      data: [{paymentIntentId, chargeId, stripeEventId, kind}], skipDuplicates: true,
    });
    return {created: result.count === 1};
  }, {isolationLevel: "ReadCommitted"});
}

/** Hold this lock until the complete paid-period transaction commits. A prior
 * refund/dispute is a manual reconciliation case, never a new grant. */
export async function assertBuilderPaymentRiskClearInTransaction(tx: Tx, paymentIntentId: string) {
  await lockPayment(tx, paymentIntentId);
  const risk = await tx.platformBuilderPaymentRiskBarrier.findUnique({where: {paymentIntentId}, select: {paymentIntentId: true}});
  if (risk) throw Error("BUILDER_PAYMENT_RISK_RECORDED");
}
