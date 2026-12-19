import "server-only";
import { prisma } from "@/lib/prisma";
import {getStripe} from "@/lib/stripe";
import {createProductCheckoutAdapter} from "@zoeskoul/platform-server/billing/platformProductCheckout";
import {collectPlatformSubscriptionPages} from "@zoeskoul/platform-server/billing/platformSubscriptionLifecycle";
import type {PlatformBillingProduct} from "@zoeskoul/platform-server/billing/productCatalog";
const adapter=(product:PlatformBillingProduct)=>createProductCheckoutAdapter({client:prisma,product,stripe:{
 account:()=>getStripe().accounts.retrieve(),
 sessions:customer=>collectPlatformSubscriptionPages({listPage:cursor=>getStripe().checkout.sessions.list({
  customer,limit:100,expand:["data.line_items"],...(cursor?{starting_after:cursor}:{})})}),
}});
const learning=adapter("learning"),builder=adapter("builder_ai");
export const readLearningCheckoutReservation=learning.read;
export const confirmLearningBillingIdentity=learning.confirmIdentity;
export const confirmBuilderBillingIdentity=builder.confirmIdentity;
/** Signed provider events may release the exact product attempt. Legacy callbacks
 * may only retire the exact old global attempt; they cannot clear another product. */
export async function releaseVerifiedProductCheckout(userId:string,attemptId:string,product:PlatformBillingProduct|null){
 const scoped=product?await (product==="learning"?learning:builder).release(userId,attemptId):false;
 if(scoped)return true;
 const legacy=await releasePlatformBillingCheckoutReservation(userId,attemptId,{client:prisma as unknown as BillingCheckoutReservationClient});
 return legacy;
}
import {
  BILLING_CHECKOUT_SESSION_LIFETIME_MS,
  BILLING_CHECKOUT_RETRY_TTL_MS,
  BILLING_CHECKOUT_RESERVATION_TTL_MS,
  reservePlatformBillingCheckout,
  releasePlatformBillingCheckoutReservation,
  type PlatformBillingCheckoutReservationClient,
  type PlatformBillingCheckoutReservationResult,
} from "@zoeskoul/platform-server/billing/platformCheckoutReservation";

export { BILLING_CHECKOUT_SESSION_LIFETIME_MS, BILLING_CHECKOUT_RETRY_TTL_MS, BILLING_CHECKOUT_RESERVATION_TTL_MS };
export type BillingCheckoutReservationClient = PlatformBillingCheckoutReservationClient;
export type BillingCheckoutReservationResult = PlatformBillingCheckoutReservationResult;

/** Zoéskoul adapter over the canonical platform-wide user reservation. */
export async function reserveBillingCheckout(
  userId: string,
  checkoutAttemptId: string,
  options: {client?: BillingCheckoutReservationClient; now?: Date} = {},
): Promise<BillingCheckoutReservationResult> {
  if(!options.client)return learning.reserve(userId,checkoutAttemptId);
  return reservePlatformBillingCheckout(userId, checkoutAttemptId, {
    client: options.client ?? (prisma as unknown as BillingCheckoutReservationClient),
    now: options.now,
  });
}

export async function releaseBillingCheckoutReservation(
  userId: string,
  checkoutAttemptId: string,
  options: {client?: BillingCheckoutReservationClient} = {},
): Promise<boolean> {
  if(!options.client){await learning.read(userId);return learning.release(userId,checkoutAttemptId);}
  return releasePlatformBillingCheckoutReservation(userId, checkoutAttemptId, {
    client: options.client ?? (prisma as unknown as BillingCheckoutReservationClient),
  });
}
