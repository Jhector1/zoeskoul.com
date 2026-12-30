import type {prepareStripeCommercePayments as prepare} from "../../../../payment/canonical/zoebuild/store/stripeCommerceCheckout";
import {storeDelegated,storeCheckout} from "./paymentService";
export type {PreparedStripeCommercePayments} from "../../../../payment/canonical/zoebuild/store/stripeCommerceCheckout";
export const STRIPE_COMMERCE_PROVIDER="stripe" as const;
export async function prepareStripeCommercePayments(input:Parameters<typeof prepare>[0]) {
  if (!input.connection.webhookSecretRef?.trim() || !await storeDelegated(input.environment)) throw Error("STORE_PAYMENT_FENCED");
  return storeCheckout(input);
}
