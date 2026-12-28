import { paymentProviders } from "@zoeskoul/provider-contracts";
import type { Prisma } from "@zoeskoul/db";
import { check, id, mode, publicOrigin } from "../security";
import { credential } from "./connections";
import { enabled, monCheckout, monVerify, square, stripe } from "./providers";
import { assertProviderPaymentMatchesCheckout } from "./provider-payment-contract";
import type { RefundRecordStatus } from "./partial-refund-policy";

export type Payment = Prisma.MerchantPaymentGetPayload<{ include: { connection: true } }>;
export type Refund = Prisma.MerchantRefundGetPayload<object>;
type SquareMoney = { currency: string; amount: number };
function endpoint(raw: string, hosts: string[]) {
  const u = new URL(raw);
  check(u.protocol === "https:" && !u.port && !u.username && !u.password && hosts.includes(u.hostname));
  return u.href;
}
function scope(p: Payment) {
  const c = p.connection;
  check(
    c.status === "active" &&
      c.environment === p.environment &&
      p.environment === mode() &&
      c.id === p.connectionId,
  );
  return enabled(c.provider);
}
export async function createHosted(p: Payment) {
  const provider = scope(p);
  const access = await credential(p.connection, "checkout");
  const redirect = publicOrigin() + "/return/" + p.id;
  if (provider === "moncash")
    return { sessionRef: p.id, checkoutUrl: await monCheckout(access, p.id, p.amountMinor) };
  if (provider === "square") {
    check(p.connection.locations.includes(id(p.locationId)));
    const { payment_link: link } = await square<{ payment_link: { order_id: string; url: string } }>(
      "/v2/online-checkout/payment-links",
      access,
      {
        idempotency_key: p.id,
        order: {
          location_id: p.locationId,
          reference_id: p.id,
          line_items: [
            { name: "Order", quantity: "1", base_price_money: { amount: p.amountMinor, currency: p.currency } },
          ],
        },
        checkout_options: { redirect_url: redirect, allow_tipping: false },
      },
    );
    return {
      sessionRef: id(link.order_id),
      checkoutUrl: endpoint(
        link.url,
        mode() === "test"
          ? ["sandbox.square.link", "squareupsandbox.com"]
          : ["square.link", "checkout.square.site"],
      ),
    };
  }
  const s = await stripe().checkout.sessions.create(
    {
      mode: "payment",
      success_url: redirect,
      cancel_url: redirect,
      client_reference_id: p.orderId,
      metadata: { paymentId: p.id },
      payment_intent_data: { metadata: { paymentId: p.id } },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: p.currency.toLowerCase(),
            unit_amount: p.amountMinor,
            product_data: { name: "Order" },
          },
        },
      ],
    },
    { stripeAccount: p.connection.accountRef, idempotencyKey: p.id },
  );
  check(s.livemode === (mode() === "live") && s.url);
  return { sessionRef: id(s.id), checkoutUrl: endpoint(s.url, ["checkout.stripe.com"]) };
}

export async function verify(p: Payment, hint?: string) {
  const provider = scope(p),
    c = p.connection;
  const access = await credential(c, "verification");
  if (provider === "moncash")
    return { chargeRef: await monVerify(access, p.id, p.amountMinor, hint), sessionRef: p.id };
  let chargeRef: string, sessionRef: string, attemptId: string, amountMinor: number, currency: string;
  if (provider === "stripe") {
    const s = await stripe().checkout.sessions.retrieve(
      id(p.sessionRef),
      { expand: ["payment_intent.latest_charge"] },
      { stripeAccount: c.accountRef },
    );
    check(
      s.livemode === (mode() === "live") &&
        s.mode === "payment" &&
        s.id === p.sessionRef &&
        s.client_reference_id === p.orderId &&
        s.metadata?.paymentId === p.id,
    );
    if (s.status === "expired" && s.payment_status === "unpaid") return "expired";
    if (s.status !== "complete" || s.payment_status !== "paid") return null;
    const pi = s.payment_intent;
    check(pi && typeof pi === "object" && pi.status === "succeeded" && pi.metadata.paymentId === p.id);
    const charge = pi.latest_charge;
    check(
      charge &&
        typeof charge === "object" &&
        charge.paid &&
        charge.captured &&
        charge.amount_captured === s.amount_total &&
        charge.currency === s.currency,
    );
    if (charge.disputed) return "disputed";
    check(charge.amount_refunded === 0);
    sessionRef = s.id;
    attemptId = s.metadata.paymentId;
    chargeRef = charge.id;
    amountMinor = charge.amount_captured;
    currency = charge.currency.toUpperCase();
  } else {
    const { order } = await square<{
      order: { id: string; reference_id: string; location_id: string; tenders?: { payment_id: string }[] };
    }>("/v2/orders/" + id(p.sessionRef), access);
    check(order.location_id === p.locationId && order.reference_id === p.id && order.id === p.sessionRef);
    if (!order.tenders?.length) return null;
    check(order.tenders.length === 1);
    const paymentId = id(order.tenders[0].payment_id);
    const { payment } = await square<{
      payment: {
        id: string;
        order_id: string;
        location_id: string;
        status: string;
        total_money: SquareMoney;
        refunded_money?: SquareMoney;
      };
    }>("/v2/payments/" + paymentId, access);
    check(
      payment.id === paymentId &&
        payment.order_id === order.id &&
        payment.location_id === p.locationId &&
        !payment.refunded_money?.amount,
    );
    if (payment.status !== "COMPLETED") return null;
    sessionRef = payment.order_id;
    attemptId = order.reference_id;
    chargeRef = payment.id;
    amountMinor = payment.total_money.amount;
    currency = payment.total_money.currency;
  }
  const organizationId = c.organizationId ?? c.ownerId;
  assertProviderPaymentMatchesCheckout(
    {
      id: p.id,
      organizationId,
      storeId: p.storeId,
      orderId: p.orderId,
      connectionId: p.connectionId,
      providerSessionId: p.sessionRef,
      connection: { id: c.id, organizationId, provider: c.provider, accountRef: c.accountRef },
      order: {
        id: p.orderId,
        organizationId,
        storeId: p.storeId,
        totalMinor: p.amountMinor,
        currency: p.currency,
      },
    },
    {
      provider,
      providerAccount: c.accountRef,
      providerPaymentId: chargeRef,
      sessionId: sessionRef,
      attemptId,
      orderId: p.orderId,
      amountMinor,
      currency,
    },
  );
  return { chargeRef, sessionRef };
}
export async function providerRefund(
  p: Payment,
  r: Refund,
  create: boolean,
): Promise<{ providerRef: string; status: RefundRecordStatus }> {
  const provider = scope(p),
    charge = id(p.chargeRef);
  check(paymentProviders[provider].refund && p.id === r.paymentId);
  const access = await credential(p.connection, "refund");
  if (provider === "stripe") {
    const s = stripe(),
      stripeAccount = p.connection.accountRef;
    const f = create
      ? await s.refunds.create(
          { charge, amount: r.amountMinor, metadata: { request: r.id } },
          { stripeAccount, idempotencyKey: r.id },
        )
      : await s.refunds.retrieve(id(r.providerRef), { stripeAccount });
    check(
      f.charge === charge &&
        f.amount === r.amountMinor &&
        f.currency.toUpperCase() === p.currency &&
        f.metadata?.request === r.id,
    );
    return {
      providerRef: id(f.id),
      status:
        f.status === "succeeded"
          ? "SUCCEEDED"
          : f.status === "failed"
            ? "FAILED"
            : f.status === "canceled"
              ? "CANCELED"
              : "PENDING",
    };
  }
  check(provider === "square");
  const { refund } = await square<{
    refund: { id: string; status: string; payment_id: string; amount_money: SquareMoney };
  }>(
    create ? "/v2/refunds" : "/v2/refunds/" + id(r.providerRef),
    access,
    create
      ? {
          idempotency_key: r.id,
          payment_id: charge,
          amount_money: { amount: r.amountMinor, currency: p.currency },
        }
      : undefined,
  );
  check(
    refund.payment_id === charge &&
      refund.amount_money.amount === r.amountMinor &&
      refund.amount_money.currency === p.currency,
  );
  return {
    providerRef: id(refund.id),
    status:
      refund.status === "COMPLETED"
        ? "SUCCEEDED"
        : refund.status === "FAILED" || refund.status === "REJECTED"
          ? "FAILED"
          : "PENDING",
  };
}
