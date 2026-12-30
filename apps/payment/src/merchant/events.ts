import { createHmac } from "node:crypto";
import { prisma, type Prisma } from "@zoeskoul/db";
import {
  paymentWork,
  authority,
  bounded,
  check,
  equal,
  hash,
  id,
  mode,
  publicOrigin,
  setting,
} from "../security";
import { enabled, stripe, square } from "./providers";
import { dispute, reconcile, resolveRefund } from "./ledger";
import { credential } from "./connections";

export function signedEvent(provider: "square" | "stripe", raw: Buffer, headers: Headers) {
  const environment = mode();
  let accountRef: string, eventId: string, kind: string, objectRef: string;
  if (provider === "square") {
    const endpoint = publicOrigin() + "/webhooks/merchant/square";
    const mac = createHmac("sha256", setting("PAYMENT_SQUARE_WEBHOOK_KEY"))
      .update(endpoint)
      .update(raw)
      .digest("base64");
    check(equal(headers.get("x-square-hmacsha256-signature") ?? "", mac));
    const e = JSON.parse(raw.toString());
    accountRef = id(e.merchant_id);
    eventId = id(e.event_id);
    const obj = e.data?.object;
    if (["payment.updated", "payment.created"].includes(e.type)) {
      kind = "session";
      objectRef = id(obj.payment.order_id);
    } else if (["refund.created", "refund.updated"].includes(e.type)) {
      kind = "refund";
      objectRef = id(obj.refund.id);
    } else if (e.type === "dispute.created") {
      kind = "dispute";
      objectRef = id(obj.dispute.disputed_payment.payment_id);
    } else return null;
  } else {
    const secret = setting("PAYMENT_CONNECT_WEBHOOK_SECRET");
    check(secret !== process.env.STRIPE_WEBHOOK_SECRET);
    const e = stripe().webhooks.constructEvent(raw, headers.get("stripe-signature") ?? "", secret);
    check(e.livemode === (environment === "live"));
    eventId = id(e.id);
    accountRef = id(e.account);
    if (e.type==="customer.subscription.updated" || e.type==="customer.subscription.deleted" ||
        e.type==="customer.subscription.created") {
      if(!e.data.object.metadata?.zoeScope)return null;
      kind="subscription"; objectRef=id(e.data.object.id);
    } else if(e.type==="invoice.paid" || e.type==="invoice.payment_failed"){
      const details=e.data.object.parent?.subscription_details;
      if(!details?.metadata?.zoeScope)return null;
      kind="subscription"; objectRef=id(details.subscription);
    } else if (e.type === "charge.refunded") {
      kind = "charge-refund";
      objectRef = id(e.data.object.id);
    } else if (e.type === "charge.dispute.created") {
      kind = "dispute";
      objectRef = id(e.data.object.charge);
    } else if (e.type === "refund.created" || e.type === "refund.updated" || e.type === "refund.failed") {
      kind = "refund";
      objectRef = id(e.data.object.id);
    } else if (
      e.type === "checkout.session.completed" ||
      e.type === "checkout.session.expired" ||
      e.type === "checkout.session.async_payment_succeeded" ||
      e.type === "checkout.session.async_payment_failed"
    ) {
      kind = "session";
      objectRef = id(e.data.object.id);
    } else return null;
  }
  return {
    id: hash(JSON.stringify([provider, environment, accountRef, eventId])),
    accountRef,
    provider,
    environment,
    kind,
    objectRef,
  } as const;
}
export async function ingest(req: Request, provider: string) {
  try {
    return await paymentWork("merchant", async () => {
      check(provider === "square" || provider === "stripe");
      enabled(provider);
      const raw = await bounded(req, 1048576);
      let event;
      try {
        event = signedEvent(provider, raw, req.headers);
      } catch {
        console.warn(JSON.stringify({ event: "webhook.invalid", provider }));
        return new Response(null, { status: 400 });
      }
      if (event) {
        const receipt = await prisma.paymentReceipt.createMany({
          data: [{ ...event, status: "queued" }],
          skipDuplicates: true,
        });
        console.info(
          JSON.stringify({ event: receipt.count ? "webhook.queued" : "webhook.duplicate", provider }),
        );
      }
      return new Response(null, { status: 204 });
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}

// A signed event can arrive before the create response is persisted. Resolve the
// original attempt through the provider, then run the normal verification path.
// No reference is written on a mismatch and no creation operation is retried.
async function recoverSession(e: Prisma.PaymentReceiptGetPayload<object>) {
  const { provider, accountRef, environment, objectRef } = e;
  const c = await prisma.paymentConnection.findFirstOrThrow({
    where: { provider, environment, accountRef, status: "active" },
  });
  let attempt: string;
  if (provider === "stripe") {
    const session = await stripe().checkout.sessions.retrieve(id(objectRef), { stripeAccount: accountRef });
    check(session.id === objectRef && session.livemode === (environment === "live"));
    attempt = id(session.metadata?.paymentId);
  } else {
    check(provider === "square");
    const { order } = await square<{ order: { id: string; reference_id: string } }>(
      "/v2/orders/" + id(objectRef),
      await credential(c, "worker"),
    );
    check(order.id === objectRef);
    attempt = id(order.reference_id);
  }
  const p = await prisma.merchantPayment.findFirstOrThrow({
    where: {
      id: attempt,
      connectionId: c.id,
      environment,
      sessionRef: null,
      state: { in: ["submitting", "review"] },
    },
    include: { connection: true },
  });
  await reconcile({ ...p, sessionRef: objectRef });
  await prisma.merchantPayment.findFirstOrThrow({
    where: { id: p.id, sessionRef: objectRef },
    select: { id: true },
  });
}

export async function processEvent(e: Prisma.PaymentReceiptGetPayload<object>) {
  const { provider, accountRef, environment, objectRef } = e;
  const connection = { provider, environment, accountRef };
  check(environment === mode());
  enabled(provider);
  if(provider==="stripe" && process.env.PAYMENT_APPLICATIONS_JSON){
    const {applications}=await import("./applications");
    if(applications().some(r=>r.catalog)){
      const {refreshRecurring}=await import("./recurring");
      if(await refreshRecurring(accountRef,e.kind,objectRef))return;
    }
  }
  check(e.kind!=="subscription");
  if (e.kind === "charge-refund") {
    check(provider === "stripe");
    const payment = await prisma.merchantPayment.findFirstOrThrow({
      where: { connection, environment, chargeRef: objectRef },
      include: { connection: true, refunds: true },
    });
    const charge = await stripe().charges.retrieve(id(objectRef), { stripeAccount: accountRef });
    check(
      charge.id === objectRef &&
        charge.livemode === (environment === "live") &&
        charge.paid &&
        charge.amount === payment.amountMinor &&
        charge.currency.toUpperCase() === payment.currency &&
        charge.amount_refunded > 0,
    );
    for (const refund of payment.refunds) {
      if (refund.providerRef && ["REVIEW", "PENDING"].includes(refund.status))
        await resolveRefund(payment, refund);
    }
    // A charge notification cannot create or authorize an unjournaled refund.
    const settled = await prisma.merchantRefund.aggregate({
      where: { paymentId: payment.id, status: "SUCCEEDED" },
      _sum: { amountMinor: true },
    });
    check(settled._sum.amountMinor === charge.amount_refunded);
    return;
  }
  if (e.kind === "refund") {
    const r = await prisma.merchantRefund.findFirst({
      where: { providerRef: objectRef, payment: { connection } },
      include: { payment: { include: { connection: true } } },
    });
    if (!r) {
      check(provider === "stripe");
      await prisma.paymentConnection.findFirstOrThrow({
        where: { ...connection, status: "active" },
        select: { id: true },
      });
      const remote = await stripe().refunds.retrieve(id(objectRef), { stripeAccount: accountRef });
      check(remote.id === objectRef);
      const lost = await prisma.merchantRefund.findFirstOrThrow({
        where: {
          id: id(remote.metadata?.request),
          providerRef: null,
          status: { in: ["SUBMITTING", "REVIEW"] },
          payment: { connection, environment, chargeRef: id(remote.charge) },
        },
        include: { payment: { include: { connection: true } } },
      });
      await resolveRefund(lost.payment, { ...lost, providerRef: objectRef });
      return;
    }
    if (r.status === "PENDING" || r.status === "REVIEW") await resolveRefund(r.payment, r);
    return;
  }
  const p = await prisma.merchantPayment.findFirst({
    where: {
      connection,
      environment,
      ...(e.kind === "session" ? { sessionRef: objectRef } : { chargeRef: objectRef }),
    },
    include: { connection: true },
  });
  if (!p && e.kind === "session") return recoverSession(e);
  check(p);
  if (e.kind === "dispute") await dispute(p);
  else await reconcile(p);
}
const retry = (attempt: number) => new Date(Date.now() + Math.min(3600000, 15000 * 2 ** attempt));
export async function sweep() {
  await authority("merchant");
  const now = new Date(),
    environment = mode(),
    lease = new Date(now.getTime() + 90000);
  const events = await prisma.paymentReceipt.findMany({
    where: { environment, status: "queued", dueAt: { lte: now } },
    take: 8,
    orderBy: { dueAt: "asc" },
  });
  for (const e of events) {
    const claim = await prisma.paymentReceipt.updateMany({
      where: { id: e.id, status: "queued", dueAt: { lte: now }, attempts: e.attempts },
      data: { dueAt: lease, attempts: { increment: 1 } },
    });
    if (!claim.count) continue;
    let status = "done";
    try {
      await processEvent(e);
    } catch {
      status = e.attempts >= 9 ? "dead" : "queued";
    }
    await prisma.paymentReceipt.updateMany({
      where: { id: e.id, attempts: e.attempts + 1 },
      data: { status, dueAt: retry(e.attempts) },
    });
  }
  const pending = await prisma.merchantPayment.findMany({
    where: { environment, dueAt: { lte: now } },
    include: { connection: true },
    take: 8,
    orderBy: { dueAt: "asc" },
  });
  for (const p of pending) {
    const claimed = await prisma.merchantPayment.updateMany({
      where: { id: p.id, dueAt: { lte: now }, version: p.version },
      data: { dueAt: lease, retries: { increment: 1 } },
    });
    if (!claimed.count) continue;
    try {
      await reconcile(p);
    } catch {
      console.warn(JSON.stringify({ event: "payment.unverified", provider: p.connection.provider }));
    }
    await prisma.merchantPayment.updateMany({
      where: { id: p.id, dueAt: lease, version: p.version },
      data:
        p.retries >= 31 ? { state: "review", dueAt: null, checkoutUrl: null } : { dueAt: retry(p.retries) },
    });
  }
  const stale = new Date(Date.now() - 120000);
  await prisma.merchantRefund.updateMany({
    where: { payment: { environment }, status: "SUBMITTING", updatedAt: { lt: stale } },
    data: { status: "REVIEW" },
  });
  const refunds = await prisma.merchantRefund.findMany({
    where: { payment: { environment }, status: "PENDING", updatedAt: { lt: stale } },
    include: { payment: { include: { connection: true } } },
    take: 4,
    orderBy: { updatedAt: "asc" },
  });
  for (const r of refunds) {
    try {
      await resolveRefund(r.payment, r);
    } catch {
      await prisma.merchantRefund.updateMany({
        where: { id: r.id, status: "PENDING" },
        data: {
          status: Date.now() - r.createdAt.getTime() > 86400000 ? "REVIEW" : "PENDING",
          updatedAt: new Date(),
        },
      });
    }
  }
  const abandoned = await prisma.paymentConnection.updateMany({
    where: {
      provider: "square",
      environment,
      status: "active",
      vault: { leaseId: { not: null }, leaseUntil: { lt: now } },
    },
    data: { status: "reauthorize" },
  });
  const expiring = await prisma.paymentConnection.findMany({
    where: {
      provider: "square",
      environment,
      status: "active",
      vault: { expiresAt: { lte: new Date(Date.now() + 86400000) } },
    },
    take: 4,
  });
  for (const c of expiring) {
    try {
      await credential(c, "worker");
    } catch {
      console.warn(JSON.stringify({ event: "refresh.failed", provider: "square" }));
    }
  }
  return {
    abandonedRefreshes: abandoned.count,
    events: events.length,
    payments: pending.length,
    refunds: refunds.length,
  };
}
