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
export type PaymentMethod = Readonly<{ connectionId: string; provider: PaymentProvider; locationId?: string }>;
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
  | { action: "refund"; target: CheckoutCommand; amountMinor: number; requestId: string }
  | { action: "history" | "events"; target: PaymentTarget & { connectionId: string }; cursor?: string }
  | { action: "ack"; target: PaymentTarget & { connectionId: string }; eventId: string };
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
