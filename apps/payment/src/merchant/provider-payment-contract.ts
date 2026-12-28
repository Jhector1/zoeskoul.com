import { CommerceInvariantError } from "./commerce-invariants";

/**
 * Shared payment/checkout trust boundary. These checks never turn a webhook,
 * browser response or provider status into *verified* payment evidence.
 * Provider-specific adapters MUST retrieve/validate authoritative provider
 * objects before passing facts to the settlement ledger.
 */
export type CommercePaymentProvider = "stripe" | "square";

export type PersistedPaymentAttemptIdentity = {
  id: string;
  organizationId: string;
  storeId: string;
  orderId: string;
  connectionId: string;
  providerSessionId: string | null;
  connection: {
    id: string;
    organizationId: string;
    provider: string;
    accountRef: string;
  };
  order: {
    id: string;
    organizationId: string;
    storeId: string;
    totalMinor: number;
    currency: string;
  };
};

/** The identity shared by validated Stripe webhook/recovery evidence today.
 * Square will need its own validator before this comparator can be used for it.
 * Optional tenant fields MUST match the persisted tenant when supplied.
 */
export type ProviderPaymentIdentityEvidence = {
  provider: CommercePaymentProvider;
  providerAccount: string;
  providerPaymentId: string;
  sessionId: string;
  attemptId: string;
  orderId: string;
  amountMinor: number;
  currency: string;
  organizationId?: string;
  storeId?: string;
  connectionId?: string;
};

function validProviderId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{3,255}$/.test(value);
}

const paymentMismatch = () => new CommerceInvariantError(
  "PAYMENT_MERCHANT_MISMATCH",
  "Payment does not match checkout merchant, amount or order",
);

/** Structural equality ONLY, not permission to settle. The caller supplies a
 * database-loaded checkout and evidence independently verified by its adapter.
 * Never construct either input directly from an HTTP request payload.
 */
export function assertProviderPaymentMatchesCheckout(
  attempt: PersistedPaymentAttemptIdentity,
  evidence: ProviderPaymentIdentityEvidence,
): void {
  if (!attempt || !evidence ||
      (evidence.provider !== "stripe" && evidence.provider !== "square") ||
      (attempt.connection.provider !== "stripe" && attempt.connection.provider !== "square" &&
        attempt.connection.provider !== "STRIPE" && attempt.connection.provider !== "SQUARE") ||
      attempt.connection.provider.toLowerCase() !== evidence.provider ||
      !attempt.organizationId || !attempt.storeId || !attempt.connectionId ||
      !validProviderId(attempt.connection.accountRef) ||
      !validProviderId(evidence.providerAccount) ||
      !validProviderId(evidence.providerPaymentId) ||
      !validProviderId(evidence.sessionId) ||
      attempt.id !== evidence.attemptId || attempt.orderId !== evidence.orderId ||
      !attempt.providerSessionId || attempt.providerSessionId !== evidence.sessionId ||
      attempt.connection.id !== attempt.connectionId ||
      attempt.connection.organizationId !== attempt.organizationId ||
      attempt.connection.accountRef !== evidence.providerAccount ||
      attempt.order.id !== attempt.orderId ||
      attempt.order.organizationId !== attempt.organizationId ||
      attempt.order.storeId !== attempt.storeId ||
      !Number.isSafeInteger(evidence.amountMinor) ||
      evidence.amountMinor < 1 || evidence.amountMinor > 2_147_483_647 ||
      attempt.order.totalMinor !== evidence.amountMinor ||
      !/^[A-Z]{3}$/.test(evidence.currency) ||
      attempt.order.currency !== evidence.currency ||
      (evidence.organizationId !== undefined && evidence.organizationId !== attempt.organizationId) ||
      (evidence.storeId !== undefined && evidence.storeId !== attempt.storeId) ||
      (evidence.connectionId !== undefined && evidence.connectionId !== attempt.connectionId)) {
    throw paymentMismatch();
  }
}

/** An expiring provider session can safely share the existing 45-minute stock
 * hold only when the provider itself enforces the payment-session expiration.
 * A locally invented deadline does NOT close a still-payable Square link.
 * Square hosted links are deliberately unsupported by this handoff path.
 */
export const HOSTED_INTERACTION_LIFECYCLE = {
  stripe: {kind: "EXPIRING_SESSION", providerExpiryEnforced: true},
  square: {kind: "HOSTED_LINK", providerExpiryEnforced: false},
} as const;

export function assertProviderEnforcedSessionExpiry(args: {
  provider: string;
  expiresAt: Date;
  stockHoldExpiresAt: Date;
  now: Date;
}): void {
  const {provider, expiresAt, stockHoldExpiresAt, now} = args;
  if (provider !== "stripe" ||
      !(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime()) ||
      !(stockHoldExpiresAt instanceof Date) || !Number.isFinite(stockHoldExpiresAt.getTime()) ||
      !(now instanceof Date) || !Number.isFinite(now.getTime()) ||
      expiresAt <= now || expiresAt > stockHoldExpiresAt) {
    throw new CommerceInvariantError("PROVIDER_RECEIPT_MISMATCH",
      "Payment provider receipt does not match the merchant checkout");
  }
}
