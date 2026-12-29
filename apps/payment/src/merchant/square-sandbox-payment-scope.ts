/**
 * A Square Sandbox OAuth token is not ready for authoritative payment reads
 * merely because an IntegrationConnection is VERIFIED. Before storing a newly
 * authorized token, inspect it through Square's authenticated token-status API.
 *
 * This pure check grants no execution authority and accepts no webhook body.
 * Existing credentials require fresh introspection/re-consent before payment reads.
 */
export const requiredSquareSandboxScopes = [
  "MERCHANT_PROFILE_READ", "PAYMENTS_READ", "PAYMENTS_WRITE",
  "ORDERS_READ", "ORDERS_WRITE",
] as const;

export class SquareSandboxPaymentScopeError extends Error {
  constructor(public readonly code: string) {
    super("Square Sandbox authorization is not ready for payment reads");
    this.name = "SquareSandboxPaymentScopeError";
  }
}

function reject(code: string): never {
  throw new SquareSandboxPaymentScopeError(code);
}

/** Only valid after server-side POST /oauth2/token/status for the exact token. */
export function assertSquareSandboxPaymentReadScopes(
  tokenStatus: unknown,
  expected: {merchantId: string; clientId: string},
): void {
  if (!tokenStatus || typeof tokenStatus !== "object" || Array.isArray(tokenStatus))
    reject("SQUARE_TOKEN_STATUS_INVALID");
  const status = tokenStatus as Record<string, unknown>;
  if (status.merchant_id !== expected.merchantId || !expected.merchantId)
    reject("SQUARE_TOKEN_SELLER_MISMATCH");
  if (status.client_id !== expected.clientId || !expected.clientId)
    reject("SQUARE_TOKEN_APPLICATION_MISMATCH");
  if (status.errors !== undefined &&
      (!Array.isArray(status.errors) || status.errors.length > 0))
    reject("SQUARE_TOKEN_STATUS_INVALID");
  if (!Array.isArray(status.scopes) ||
      !status.scopes.every(scope => typeof scope === "string"))
    reject("SQUARE_TOKEN_SCOPES_INVALID");
  const granted = new Set(status.scopes as string[]);
  if (!requiredSquareSandboxScopes.every(scope => granted.has(scope)))
    reject("SQUARE_PAYMENT_READ_RECONSENT_REQUIRED");
}
