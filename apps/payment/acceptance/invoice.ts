import {vi} from "vitest";
export function fixture(n: string, product = n) {
  const start = Math.floor(Date.now() / 1000) - 3600,
    end = start + 30 * 86400;
  const mode = { livemode: true };
  const invoice = {
    ...mode,
    object: "invoice",
    id: "in_" + n,
    status: "paid",
    collection_method: "charge_automatically",
    billing_reason: "subscription_cycle",
    amount_due: 1500,
    amount_paid: 1500,
    amount_remaining: 0,
    total: 1500,
    currency: "usd",
    customer: "cus_" + n,
    parent: { type: "subscription_details", subscription_details: { subscription: "sub_" + n } },
  };
  const line = {
    ...mode,
    object: "line_item",
    amount: 1500,
    currency: "usd",
    quantity: 1,
    parent: {
      type: "subscription_item_details",
      subscription_item_details: { proration: false, subscription: "sub_" + n, subscription_item: "si_" + n },
    },
    pricing: { type: "price_details", price_details: { price: "price_" + product, product: "prod_" + product } },
    period: { start, end },
  };
  const payment = {
    ...mode,
    object: "invoice_payment",
    id: "inpay_" + n,
    invoice: "in_" + n,
    status: "paid",
    amount_paid: 1500,
    amount_requested: 1500,
    currency: "usd",
    payment: { type: "payment_intent", payment_intent: "pi_" + n },
  };
  const item = {
    id: "si_" + n,
    quantity: 1,
    current_period_start: start,
    current_period_end: end,
    price: {
      ...mode,
      id: "price_" + product,
      product: "prod_" + product,
      currency: "usd",
      unit_amount: 1500,
      recurring: { interval: "month", interval_count: 1 },
    },
  };
  const sub = {
    ...mode,
    object: "subscription",
    id: "sub_" + n,
    status: "active",
    customer: "cus_" + n,
    metadata: { billingProduct: "builder_ai" },
    items: { has_more: false, data: [item] },
  };
  const charge = {
    ...mode,
    object: "charge",
    id: "ch_" + n,
    payment_intent: "pi_" + n,
    customer: "cus_" + n,
    currency: "usd",
    amount: 1500,
    amount_captured: 1500,
    status: "succeeded",
    paid: true,
    captured: true,
    refunded: false,
    disputed: false,
    amount_refunded: 0,
  };
  const intent = {
    ...mode,
    object: "payment_intent",
    id: "pi_" + n,
    customer: "cus_" + n,
    status: "succeeded",
    currency: "usd",
    amount: 1500,
    amount_received: 1500,
    latest_charge: charge,
  };
  const lines = { has_more: false, data: [line] },
    payments = { has_more: false, data: [payment] };
  const reader = {
    retrieveInvoice: vi.fn(async () => invoice),
    listInvoiceLines: vi.fn(async () => lines),
    listInvoicePayments: vi.fn(async () => payments),
    retrieveSubscription: vi.fn(async () => sub),
    retrievePaymentIntent: vi.fn(async () => intent),
  };
  const input = {
    invoiceId: "in_" + n,
    secretKey: "sk_live_fixture",
    catalog: [{ product: "builder_ai" as const, tier: "subscription" as const, priceId: "price_" + product }],
    builderProductIds: new Set(["prod_" + product]),
    reader,
  };
  return { input, invoice, line, payment, item, sub, charge, intent, lines, payments, reader };
}
