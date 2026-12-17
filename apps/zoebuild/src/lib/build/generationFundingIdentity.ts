import { createHash } from "node:crypto";

/** Trusted server admission only; never deserialize this scope from a request. */
export type GenerationFundingScope = "free_generation";
export type MeteredFundingScope = "free_chat" | GenerationFundingScope;

/** Keep paid and historical chat identities unchanged. Bind new Free requests
 * to the owner AND the original logical attempt (including fallback/step). */
export function generationReservationKey(userId: string, operationKey: string,
  scope?: GenerationFundingScope): string {
  if (scope === undefined) return operationKey;
  if (scope !== "free_generation" || !userId.trim() || !operationKey.trim())
    throw new Error("AI_METERING_FUNDING_SCOPE_INVALID");
  return `zb:free-generation:${createHash("sha256").update(JSON.stringify([userId, operationKey])).digest("hex")}`;
}

/** Reject mismatched namespaces before even the token-count endpoint is called.
 * The ledger independently rechecks the same boundary under its wallet lock. */
export function meteredFundingIdentityMatches(key: string, scope?: MeteredFundingScope): boolean {
  const keyScope = key.startsWith("zb:free-chat:") ? "free_chat" :
    key.startsWith("zb:free-generation:") ? "free_generation" : undefined;
  return (scope === undefined || scope === "free_chat" || scope === "free_generation") && scope === keyScope;
}
