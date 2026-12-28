/** Scope of this integration, never a promise of merchant eligibility. */
const base = {
  merchantTypes: ["direct"],
  methods: ["hosted"],
  recurring: false,
  refund: false,
  partialRefund: false,
  capture: false,
  marketplace: false,
  settlement: false,
  webhook: false,
  sandbox: true,
  disputes: false,
} as const;
const cards = {
  ...base,
  currencies: ["USD"],
  countries: ["US"],
  refund: true,
  partialRefund: true,
  webhook: true,
  disputes: true,
} as const;
export const paymentProviders = {
  stripe: { ...cards, authorization: "connect", platformRecurring: true },
  square: { ...cards, authorization: "pkce" },
  moncash: { ...base, currencies: ["HTG"], countries: ["HT"], authorization: "client_credentials" },
  natcash: {
    ...base,
    methods: [],
    merchantTypes: [],
    currencies: [],
    countries: [],
    sandbox: false,
    authorization: "blocked",
  },
} as const;
export type PaymentProvider = keyof typeof paymentProviders;
export type PaymentTarget = Readonly<{ storeId: string; projectId: string; deploymentId: string }>;
export type PaymentMethod = Readonly<{
  connectionId: string;
  provider: PaymentProvider;
  locationId?: string | null;
}>;
export type MerchantState =
  | "submitting"
  | "pending"
  | "succeeded"
  | "expired"
  | "review"
  | "disputed"
  | "partially_refunded"
  | "refunded";
export type CheckoutCommand = PaymentTarget & { connectionId: string; orderId: string };
export type CheckoutResult = { orderId: string; paymentId: string; state: MerchantState; url?: string };
export type MerchantCommand =
  | { action: "methods"; target: PaymentTarget }
  | { action: "checkout" | "status"; target: CheckoutCommand }
  | { action: "history" | "events"; target: PaymentTarget & { connectionId: string }; cursor?: string }
  | { action: "ack"; target: PaymentTarget & { connectionId: string }; eventId: string };
export type MerchantRefundCommand = {
  action: "refund";
  connectionId: string;
  target: PaymentTarget & { orderId: string };
  amountMinor: number;
  requestId: string;
};
export type PaymentNotification = Readonly<{
  id: string;
  paymentId: string;
  storeId: string;
  connectionId: string;
  orderId: string;
  environment: "test" | "live";
  state: MerchantState;
  version: number;
  amountMinor: number;
  currency: string;
  createdAt: string;
}>;
export type PaymentOperations = {
  authorize?: (state: string, callback: string, challenge?: string) => string;
  revoke?: () => Promise<void>;
  health?: () => Promise<{ accountRef: string; locations: string[] }>;
  refresh?: () => Promise<void>;
  create: (order: CheckoutCommand) => Promise<CheckoutResult>;
  verify: (paymentId: string) => Promise<MerchantState>;
  cancel?: (paymentId: string) => Promise<void>;
  capture?: (paymentId: string) => Promise<void>;
  refund?: (paymentId: string, minor: number, key: string) => Promise<string>;
  settlements?: (cursor?: string) => Promise<readonly string[]>;
};

// Construct only in the trusted Commerce backend. The transport owns service keys.
// Resolve target from authenticated deployment context and authorize the buyer
// against the local order before exposing checkout or status to generated apps.
export function commercePayments(
  target: PaymentTarget,
  environment: "test" | "live",
  send: (caller: "commerce", path: "/internal/commerce", request: Request) => Promise<Response>,
) {
  const scope = { projectId: target.projectId, storeId: target.storeId, deploymentId: target.deploymentId };
  async function call<T>(cmd: MerchantCommand): Promise<T> {
    const result = await send(
      "commerce",
      "/internal/commerce",
      new Request("https://payment.invalid", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...cmd, environment }),
      }),
    );
    if (!result.ok) throw Error("COMMERCE_PAYMENT_UNAVAILABLE");
    return (await result.json()) as T;
  }
  async function order(action: "checkout" | "status", orderId: string, connectionId: string) {
    const r = await call<CheckoutResult>({ action, target: { ...scope, orderId, connectionId } });
    if (r.orderId !== orderId || !r.paymentId) throw Error("COMMERCE_ORDER_MISMATCH");
    if (r.url) {
      const u = new URL(r.url);
      if (u.protocol !== "https:" || u.username || u.password || r.state !== "pending")
        throw Error("COMMERCE_REDIRECT_INVALID");
    }
    return r;
  }
  return {
    methods: () => call<PaymentMethod[]>({ action: "methods", target: scope }),
    checkout: (orderId: string, connectionId: string) => order("checkout", orderId, connectionId),
    status: (orderId: string, connectionId: string) => order("status", orderId, connectionId),
    // commit must atomically persist the event id, verify order, amount, currency
    // and contiguous version, and apply local rules. A lost ack replays the same id.
    async synchronize(connectionId: string, commit: (event: PaymentNotification) => Promise<void>) {
      const target = { ...scope, connectionId };
      const events = await call<PaymentNotification[]>({ action: "events", target });
      if (!Array.isArray(events) || events.length > 50) throw Error("PAYMENT_BATCH_INVALID");
      for (const event of events) {
        if (
          event.environment !== environment ||
          event.storeId !== scope.storeId ||
          event.connectionId !== connectionId ||
          !event.paymentId ||
          !event.orderId ||
          !Number.isSafeInteger(event.version) ||
          event.version < 1 ||
          !Number.isSafeInteger(event.amountMinor) ||
          event.amountMinor < 1 ||
          !/^[A-Z]{3}$/.test(event.currency) ||
          event.id !== event.paymentId + "_" + event.version
        )
          throw Error("PAYMENT_NOTIFICATION_MISMATCH");
        const eventId = event.id;
        await commit(Object.freeze(event));
        const ack = await call<{ ok: boolean }>({ action: "ack", target, eventId });
        if (ack.ok !== true) throw Error("PAYMENT_ACK_UNKNOWN");
      }
      return events.length;
    },
  };
}
