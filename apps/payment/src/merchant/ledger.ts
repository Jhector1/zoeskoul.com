import { standaloneRelease } from "./standalone";
import { prisma, type Prisma } from "@zoeskoul/db";
import type { CheckoutCommand, PaymentTarget, MerchantState } from "@zoeskoul/provider-contracts";
import { check, id, mode, limit } from "../security";
import { enabled, supports } from "./providers";
import { ownerFor, target } from "./connections";
import { verify, createHosted, providerRefund, type Payment, type Refund } from "./adapters";
import { assertMonotonicRefundJournal } from "./provider-refund-journal-policy";
import type { RefundRecordStatus } from "./partial-refund-policy";

export async function methods(t: PaymentTarget) {
  const ownerId = await ownerFor(t);
  const pin = standaloneRelease(t);
  const rows = await prisma.paymentBinding.findMany({
    where: {
      ...target(t),
      ...(pin ? { connectionId: pin.scope.connectionId } : {}),
      revokedAt: null,
      connection: {
        ownerId,
        organizationId: null,
        status: "active",
        environment: mode(),
        capabilities: { has: "checkout" },
      },
    },
    include: { connection: true },
    take: 100,
  });
  return rows.flatMap((b) => {
    try {
      const provider = enabled(b.connection.provider);
      if (provider === "square" && !b.connection.locations.includes(b.locationId ?? "")) return [];
      return [{ provider, connectionId: b.connectionId, locationId: b.locationId }];
    } catch {
      return [];
    }
  });
}
export async function binding(t: PaymentTarget & { connectionId: string }) {
  const b = (await methods(t)).find((b) => b.connectionId === id(t.connectionId));
  check(b);
  return b;
}
export function view(p: Payment) {
  return {
    orderId: p.orderId,
    paymentId: p.id,
    state: p.state,
    ...(p.state === "pending" && p.checkoutUrl ? { url: p.checkoutUrl } : {}),
  };
}
export async function lookup(t: CheckoutCommand) {
  await binding(t);
  return prisma.merchantPayment.findFirstOrThrow({
    where: { ...target(t), orderId: id(t.orderId), connectionId: t.connectionId, environment: mode() },
    include: { connection: true },
  });
}
export async function checkout(t: CheckoutCommand) {
  const b = await binding(t),
    orderId = id(t.orderId),
    scope = target(t),
    environment = mode();
  await limit("checkout:" + b.connectionId, 30);
  const p = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CommerceOrder" WHERE id=${orderId} AND "storeId"=${scope.storeId} FOR UPDATE`;
    const existing = await tx.merchantPayment.findUnique({
      where: { storeId_orderId: { storeId: t.storeId, orderId } },
      include: { connection: true },
    });
    if (existing) {
      check(
        existing.connectionId === b.connectionId &&
          existing.environment === environment &&
          existing.deploymentId === t.deploymentId &&
          existing.projectId === t.projectId,
      );
      return { existing };
    }
    // Commerce must explicitly route the order to this authority. No legacy session,
    // expiring inventory hold, amount, currency or merchant selected by the browser.
    const order = await tx.commerceOrder.findFirstOrThrow({
      where: {
        id: orderId,
        storeId: t.storeId,
        status: "pending",
        paymentStatus: "pending",
        paymentEnvironment: environment,
        paymentProvider: "payment",
        paymentProviderRef: null,
        checkoutExpiresAt: null,
        inventoryReservations: { none: {} },
      },
    });
    check(
      supports(b.provider, order.currency) &&
        order.totalMinor > 0 &&
        order.subtotalMinor + order.shippingMinor + order.taxMinor - order.discountMinor === order.totalMinor,
    );
    await tx.paymentBinding.findFirstOrThrow({
      where: {
        ...scope,
        connectionId: b.connectionId,
        locationId: b.locationId,
        revokedAt: null,
        connection: { status: "active", environment, provider: b.provider },
      },
    });
    const created = await tx.merchantPayment.create({
      data: {
        ...scope,
        connectionId: b.connectionId,
        orderId,
        environment,
        amountMinor: order.totalMinor,
        currency: order.currency,
        locationId: b.locationId,
        state: "submitting",
        dueAt: new Date(Date.now() + 60000),
      },
      include: { connection: true },
    });
    await tx.commerceOrder.update({ where: { id: orderId }, data: { paymentProviderRef: created.id } });
    return { created };
  });
  if (p.existing) return view(p.existing);
  const payment = p.created;
  try {
    const result = await createHosted(payment);
    return view(
      await prisma.merchantPayment.update({
        where: { id: payment.id, state: "submitting" },
        data: { ...result, state: "pending", dueAt: new Date(Date.now() + 30000) },
        include: { connection: true },
      }),
    );
  } catch {
    // No second provider request, including after process death or lost DB acknowledgement.
    await prisma.merchantPayment.updateMany({
      where: { id: payment.id, state: "submitting" },
      data: { state: "review" },
    });
    return view(await lookup(t));
  }
}

async function publish(
  tx: Prisma.TransactionClient,
  p: Payment,
  state: MerchantState,
  chargeRef = p.chargeRef,
  sessionRef = p.sessionRef,
) {
  const updated = await tx.merchantPayment.update({
    where: { id: p.id, version: p.version, state: p.state },
    data: { state, chargeRef, sessionRef, version: { increment: 1 }, dueAt: null, checkoutUrl: null },
  });
  await tx.paymentOutbox.create({
    data: {
      id: p.id + "_" + updated.version,
      connectionId: p.connectionId,
      storeId: p.storeId,
      orderId: p.orderId,
      state,
      amountMinor: p.amountMinor,
      currency: p.currency,
      version: updated.version,
    },
  });
}
export async function reconcile(p: Payment, hint?: string) {
  if (!["submitting", "pending", "review"].includes(p.state)) return;
  const result = await verify(p, hint);
  if (!result) return;
  await prisma.$transaction(
    async (tx) => {
      const order = await tx.commerceOrder.findFirstOrThrow({
        where: {
          id: p.orderId,
          storeId: p.storeId,
          paymentProvider: "payment",
          paymentEnvironment: p.environment,
          paymentProviderRef: p.id,
          totalMinor: p.amountMinor,
          currency: p.currency,
        },
      });
      check(order.status === "pending" && order.paymentStatus === "pending");
      if (typeof result === "string") return publish(tx, p, result);
      await publish(tx, p, "succeeded", result.chargeRef, result.sessionRef);
    },
    { isolationLevel: "Serializable" },
  );
}

async function locked(tx: Prisma.TransactionClient, paymentId: string) {
  await tx.$queryRaw`SELECT id FROM "MerchantPayment" WHERE id=${paymentId} FOR UPDATE`;
  const p = await tx.merchantPayment.findUniqueOrThrow({
    where: { id: paymentId },
    include: { connection: true, refunds: true },
  });
  check(
    p.environment === mode() &&
      p.chargeRef &&
      p.connection.status === "active" &&
      p.connection.capabilities.includes("refund"),
  );
  return p;
}
export async function refund(p: Payment, requestId: string, amountMinor: number) {
  check(Number.isSafeInteger(amountMinor) && amountMinor > 0 && amountMinor <= p.amountMinor);
  id(requestId);
  const result = await prisma.$transaction(async (tx) => {
    const row = await locked(tx, p.id);
    const previous = row.refunds.find((r) => r.requestId === requestId);
    if (previous) {
      check(previous.amountMinor === amountMinor);
      return { previous };
    }
    check(["succeeded", "partially_refunded"].includes(row.state));
    const committed = row.refunds
      .filter((r) => !["FAILED", "CANCELED"].includes(r.status))
      .reduce((sum, r) => sum + r.amountMinor, 0);
    check(committed + amountMinor <= row.amountMinor);
    const created = await tx.merchantRefund.create({
      data: { paymentId: p.id, amountMinor, requestId, status: "SUBMITTING" },
    });
    return { created };
  });
  if (result.previous) return { refundId: result.previous.id, status: result.previous.status };
  const r = result.created;
  try {
    return await resolveRefund(p, r, true);
  } catch {
    await prisma.merchantRefund.updateMany({
      where: { id: r.id, status: "SUBMITTING" },
      data: { status: "REVIEW" },
    });
    return { refundId: r.id, status: "REVIEW" };
  }
}
export async function resolveRefund(p: Payment, r: Refund, create = false) {
  const outcome = await providerRefund(p, r, create);
  check(!r.providerRef || r.providerRef === outcome.providerRef);
  return prisma.$transaction(async (tx) => {
    const row = await locked(tx, p.id),
      provider = enabled(row.connection.provider);
    check(provider !== "moncash" && row.chargeRef);
    const scope = {
      provider: provider as "stripe" | "square",
      providerAccount: row.connection.accountRef,
      organizationId: row.connection.organizationId ?? row.connection.ownerId,
      paymentId: p.id,
      providerChargeId: row.chargeRef,
      currency: p.currency,
      amountMinor: p.amountMinor,
    };
    const journal = (items: Refund[]) =>
      items
        .filter((i) => i.providerRef)
        .map((i) => ({
          ...scope,
          providerRefundId: i.providerRef!,
          amountMinor: i.amountMinor,
          status: i.status as RefundRecordStatus,
        }));
    const updated = await tx.merchantRefund.update({
      where: { id: r.id, paymentId: p.id, status: r.status },
      data: outcome,
    });
    const totals = assertMonotonicRefundJournal(
      scope,
      journal(row.refunds.map((i) => (i.id === r.id ? updated : i))),
      journal(row.refunds),
    );
    if (outcome.status === "SUCCEEDED" && row.state !== "disputed") {
      await publish(tx, row, totals.fullyRefunded ? "refunded" : "partially_refunded");
    }
    return { refundId: r.id, status: outcome.status };
  });
}
export async function dispute(p: Payment) {
  if (p.state !== "disputed") await prisma.$transaction((tx) => publish(tx, p, "disputed"));
}
