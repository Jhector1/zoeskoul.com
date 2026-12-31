import { createHash } from "node:crypto";

/** Trusted server admission only; never deserialize this scope from a request. */
export type GenerationFundingScope = "free_generation" | "admin_support";
export type MeteredFundingScope = "free_chat" | GenerationFundingScope;

/** Keep paid and historical chat identities unchanged. Bind new Free requests
 * to the owner AND the original logical attempt (including fallback/step). */
export function generationReservationKey(userId: string, operationKey: string,
  scope?: GenerationFundingScope): string {
  if (scope === undefined) return operationKey;
  if ((scope !== "free_generation" && scope !== "admin_support") || !userId.trim() || !operationKey.trim())
    throw new Error("AI_METERING_FUNDING_SCOPE_INVALID");
  const prefix = scope === "free_generation" ? "zb:free-generation:" : "zb:admin-support:";
  return `${prefix}${createHash("sha256").update(JSON.stringify([userId, operationKey])).digest("hex")}`;
}

/** Reject mismatched namespaces before even the token-count endpoint is called.
 * The ledger independently rechecks the same boundary under its wallet lock. */
export function meteredFundingIdentityMatches(key: string, scope?: MeteredFundingScope): boolean {
  const keyScope = key.startsWith("zb:free-chat:") ? "free_chat" :
    key.startsWith("zb:free-generation:") ? "free_generation" :
    key.startsWith("zb:admin-support:") ? "admin_support" : undefined;
  return (scope === undefined || scope === "free_chat" || scope === "free_generation" || scope === "admin_support") && scope === keyScope;
}

export function mailOperationId(userId:string,projectId:string,proposal:boolean,requestId:string){
  return "zm:"+createHash("sha256").update(JSON.stringify([userId,projectId,proposal,requestId])).digest("hex");
}
