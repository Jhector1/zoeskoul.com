import {recordZoeBuildAiCreditCheckoutSession} from "@/lib/billing/zoeBuildAiCreditCheckoutAttempt";
import {historicalCreditPack} from "@/lib/billing/zoeBuildAiCreditCatalog.server";
import "server-only";
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { grantAiCreditLot } from "@zoeskoul/platform-server/ai-credits/ledger";
import {
  approvedZoeBuildCreditPacks,
  reconcileZoeBuildAiCreditCheckout,
  type CreditFundingMode,
  type ZoeBuildAiCreditStripeDeps,
} from "@/lib/billing/zoeBuildAiCreditStripeFunding";

const deps: ZoeBuildAiCreditStripeDeps = {
  async retrieveSession(id) {
    const session = await getStripe().checkout.sessions.retrieve(id);
    return {
      id: session.id, livemode: session.livemode,
      status: session.status, mode: session.mode,
      payment_status: session.payment_status,
      customer: typeof session.customer === "string" ? session.customer : session.customer?.id ?? null,
      payment_intent: typeof session.payment_intent === "string"
        ? session.payment_intent : session.payment_intent?.id ?? null,
      currency: session.currency, amount_total: session.amount_total,
      amount_subtotal: session.amount_subtotal,
      metadata: session.metadata, total_details: session.total_details,
    };
  },
  async listLineItems(id) {
    const items = await getStripe().checkout.sessions.listLineItems(id, { limit: 2 });
    return { has_more: items.has_more, data: items.data.map((item) => ({
      quantity: item.quantity,
      priceId: item.price?.id ?? null,
      amount_subtotal: item.amount_subtotal,
      amount_total: item.amount_total,
    })) };
  },
  async retrievePaymentIntent(id) {
    const payment = await getStripe().paymentIntents.retrieve(id, { expand: ["latest_charge"] });
    const charge = typeof payment.latest_charge === "object" ? payment.latest_charge : null;
    return {
      id: payment.id, livemode: payment.livemode,
      status: payment.status, currency: payment.currency,
      amount: payment.amount, amount_received: payment.amount_received,
      latestCharge: charge ? {
        paymentIntentId: typeof charge.payment_intent === "string"
          ? charge.payment_intent : charge.payment_intent?.id ?? null,
        paid: charge.paid, captured: charge.captured,
        refunded: charge.refunded, disputed: charge.disputed,
        amount: charge.amount, amount_refunded: charge.amount_refunded,
        currency: charge.currency,
      } : null,
    };
  },
  async findUserIdByCustomerId(customerId) {
    const user = await prisma.user.findUnique({ where: { stripeCustomerId: customerId }, select: { id: true } });
    return user?.id ?? null;
  },
  async findCheckoutAttempt(attemptId) {
    const row = await prisma.zoeBuildAiCreditCheckoutAttempt.findUnique({
      where: { attemptId },
      select: { attemptId: true, userId: true, priceId: true,
        customerId: true, stripeSessionId: true, amountUsdMinor:true,
        creditUnits:true,pricingVersion:true },
    });
    return row;
  },
  async recoverFixedSession(proof,sessionId){
    if(proof.stripeSessionId!==null||!sessionId.startsWith("cs_live_"))return false;
    const sessions=await getStripe().checkout.sessions.list({customer:proof.customerId,limit:100});
    if(sessions.has_more||sessions.data.length>100)return false;
    const matches=sessions.data.filter(s=>s.metadata?.checkoutAttemptId===proof.attemptId&&s.metadata?.zoebuildAiCreditPurchase==="v1");
    if(matches.length!==1||matches[0]?.id!==sessionId||matches[0].livemode!==true||matches[0].metadata?.creditPackPriceId!==proof.priceId)return false;
    await recordZoeBuildAiCreditCheckoutSession({client:prisma,attemptId:proof.attemptId,userId:proof.userId,customerId:proof.customerId,priceId:proof.priceId,stripeSessionId:sessionId,live:true});
    return true;
  },
  async grantPurchasedCredits({userId, sourceKey, units}) {
    return grantAiCreditLot({client: prisma, userId, sourceKey, units,
      kind: "purchased", origin: "verified-stripe-payment", expiresAt: null });
  },
};

/** Only the signed existing Stripe webhook calls this. No public grant route. */
export async function reconcileZoeBuildAiCreditCheckoutEvent(event: Stripe.Event) {
  const rawMode = process.env.ZOEBUILD_AI_CREDIT_FUNDING_MODE;
  const mode: CreditFundingMode = rawMode === "sandbox-only" || rawMode === "live" ? rawMode : "off";
  if(event.livemode){
    // The existing signature and Stripe environment guards run before this adapter.
    // A retired offer must still settle an already admitted exact payment.
    const priceId=(event.data.object as Stripe.Checkout.Session).metadata?.creditPackPriceId;
    const pack=priceId?await historicalCreditPack(priceId):null;
    return reconcileZoeBuildAiCreditCheckout({event,deps,mode:"live",approvedPacks:pack?[pack]:[]});
  }
  return reconcileZoeBuildAiCreditCheckout({event,deps,mode,approvedPacks:approvedZoeBuildCreditPacks(mode)});
}
