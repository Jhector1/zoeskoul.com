import "server-only";
import { paymentWebIdentity } from "@zoeskoul/platform-server/payment/webIdentity";

/** Only identity, never roles or entitlement claims from the product caller. */
export async function requestAuth() {
  const delegated = paymentWebIdentity();
  if (delegated !== undefined) return delegated === null ? null : {user:{id:delegated, email:null}};
  if (process.env.PAYMENT_RUNTIME === "canonical") return null;
  const { auth } = await import("@/lib/auth");
  return auth();
}
