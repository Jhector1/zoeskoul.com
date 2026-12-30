import "server-only";
import { withAuthority } from "@zoeskoul/platform-server/payment/admission";
import { sendPayment } from "@zoeskoul/platform-server/payment";
import type { PreparedStripeCommercePayments } from "./stripeCommerceCheckout";
import type { CommercePaymentInspection } from "@zoeskoul/provider-contracts";

type Store = { buildProjectId: string; environment: "test" | "live"; connection: { id: string } };
export async function storeDelegated(environment: string) {
  return withAuthority("merchant", "product", async (owner) => owner === "delegate", environment);
}
async function invoke(input: Store, orderId: string, action: string, reference?: string) {
  const body = {
    projectId: input.buildProjectId,
    environment: input.environment,
    connectionId: input.connection.id,
    orderId,
    action,
    reference,
  };
  const response = await sendPayment(
    "zoebuild",
    "/internal/store",
    new Request("https://payment.invalid", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  if (!response.ok) throw Error("STORE_PAYMENT_UNAVAILABLE");
  return response.json();
}
export function storeCheckout(input: Store): PreparedStripeCommercePayments {
  return {
    provider: "stripe",
    forOrder: (order) => ({
      async createPaymentSession(request) {
        if (
          request.orderId !== order.id ||
          request.idempotencyKey !== order.id ||
          request.amountMinor !== order.totalMinor ||
          request.currency !== order.currency
        )
          throw Error("STORE_ORDER_MISMATCH");
        const r = await invoke(input, order.id, "checkout");
        const url = new URL(r.redirectUrl);
        if (
          url.origin !== "https://checkout.stripe.com" ||
          url.username ||
          url.password ||
          !/^cs_/.test(r.remoteResourceId)
        )
          throw Error("STORE_REDIRECT_INVALID");
        return {
          remoteResourceId: r.remoteResourceId,
          redirectUrl: r.redirectUrl,
          expiresAt: new Date(r.expiresAt),
        };
      },
    }),
  };
}
export async function inspectStore(
  input: Store,
  orderId: string,
  reference: string,
  action: "inspect" | "expire",
): Promise<CommercePaymentInspection> {
  const result = await invoke(input, orderId, action, reference);
  if (result.remoteResourceId !== reference || !["paid", "pending", "expired", "unknown"].includes(result.state))
    throw Error("STORE_INSPECTION_INVALID");
  return { remoteResourceId: reference, state: result.state };
}
export async function storeWebhook(request: Request, projectId: string, environment: string) {
  const query = new URLSearchParams({ projectId, environment });
  return sendPayment(
    "zoebuild",
    "/internal/store/stripe/webhook",
    new Request("https://payment.invalid/?" + query, {
      method: "POST",
      headers: { "stripe-signature": request.headers.get("stripe-signature") ?? "" },
      body: new Uint8Array(await (await import("@zoeskoul/platform-server/payment")).bounded(request, 1048576)),
    }),
  );
}

export async function settleStore(input:Store,order:{buildProjectId:string;orderId:string;providerRef:string},state:"paid"|"expired") {
  if(input.buildProjectId!==order.buildProjectId)throw Error("STORE_ORDER_MISMATCH");
  return invoke(input,order.orderId,state,order.providerRef);
}
