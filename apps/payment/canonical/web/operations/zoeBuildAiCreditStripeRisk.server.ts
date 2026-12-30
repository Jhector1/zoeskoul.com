import "server-only";
import type Stripe from "stripe";
import {prisma} from "@/lib/prisma";
import {getStripe} from "@/lib/stripe";
import {freezeAiCreditWalletForVerifiedStripeRisk} from "@zoeskoul/platform-server/ai-credits/ledger";
import {recordVerifiedBuilderPaymentRisk} from "@zoeskoul/platform-server/billing/platformBuilderPaymentRiskBarrier";
import {reconcileZoeBuildStripeRiskEvent, type ZoeBuildStripeRiskDeps} from "@/lib/billing/zoeBuildAiCreditStripeRisk";

function expandableId(v: string | {id: string} | null | undefined): string | null {
  return typeof v === "string" ? v : v?.id ?? null;
}
const deps: ZoeBuildStripeRiskDeps = {
  async retrieveRefund(id) {
    const refund = await getStripe().refunds.retrieve(id);
    return {id: refund.id,
      chargeId: expandableId(refund.charge), status: refund.status ?? null, amount: refund.amount};
  },
  async retrieveDispute(id) {
    const dispute = await getStripe().disputes.retrieve(id);
    return {id: dispute.id, livemode: dispute.livemode,
      chargeId: expandableId(dispute.charge), status: dispute.status, amount: dispute.amount};
  },
  async retrieveCharge(id) {
    const charge = await getStripe().charges.retrieve(id);
    return {id: charge.id, livemode: charge.livemode,
      paymentIntentId: expandableId(charge.payment_intent),
      paid: charge.paid, captured: charge.captured, currency: charge.currency,
      amount: charge.amount, amountRefunded: charge.amount_refunded, disputed: charge.disputed};
  },
  async retrieveChargeRefunds(chargeId) {
    const page=await getStripe().refunds.list({charge:chargeId,limit:100});
    return {hasMore:page.has_more,refunds:page.data.map(refund=>({id:refund.id,
      chargeId:expandableId(refund.charge),currency:refund.currency,status:refund.status??null,amount:refund.amount}))};
  },
  async recordPaymentRisk(data) {
    return recordVerifiedBuilderPaymentRisk({client: prisma, ...data});
  },
  async findFundingLot(sourceKey) {
    const lot = await prisma.aiCreditLot.findUnique({where: {sourceKey}, select: {userId: true}});
    if (lot) return lot;
    const prefix = "stripe:zoebuild:pi:";
    if (!sourceKey.startsWith(prefix)) return null;
    const payment = await prisma.platformBuilderPeriodPayment.findUnique({where:{paymentIntentId:sourceKey.slice(prefix.length)},select:{lot:{select:{userId:true}}}});
    const upgrade = await prisma.platformBuilderUpgradePayment.findUnique({where:{paymentIntentId:sourceKey.slice(prefix.length)},select:{lot:{select:{userId:true}}}});
    if(payment&&upgrade)throw Error("STRIPE_RISK_FUNDING_CONFLICT");
    return payment?.lot ?? upgrade?.lot ?? null;
  },
  async freezeRisk(data) {
    return freezeAiCreditWalletForVerifiedStripeRisk({client: prisma, ...data});
  },
};

/** Only entered after the signed Stripe webhook verifies event authenticity. */
export function reconcileZoeBuildStripeRiskWebhook(event: Stripe.Event) {
  return reconcileZoeBuildStripeRiskEvent({event, deps});
}

/** Operator recovery of exactly one previously processed, funded refund. No
 * StripeEvent reset, synthetic provider event, new payment or cancellation.
 * Fresh provider verification is performed by the same webhook adapter. */
export async function reconcileHistoricalBuilderRefund(input:Readonly<{userId:string;eventId:string}>) {
  const {userId,eventId}=input;
  if (!userId || userId.length>160 || !/^evt_[A-Za-z0-9_]{1,150}$/.test(eventId))
    throw Error("BUILDER_REFUND_REPLAY_INVALID");
  const [receipt,risk,wallet]=await Promise.all([
    prisma.stripeEvent.findUnique({where:{id:eventId}}),
    prisma.aiCreditPaymentRiskEvent.findUnique({where:{eventKey:`stripe:zoebuild:risk:${eventId}`}}),
    prisma.aiCreditWallet.findUnique({where:{userId},select:{riskFrozenAt:true}}),
  ]);
  if (!receipt || receipt.status!=="processed" || !receipt.processedAt || !risk || risk.userId!==userId ||
      risk.kind!=="refund" || receipt.objectId!==risk.providerObjectId ||
      !(receipt.type==="charge.refunded" || receipt.type.startsWith("refund.")))
    throw Error("BUILDER_REFUND_REPLAY_CONFLICT");
  const [payment,barrier]=await Promise.all([
    prisma.platformBuilderPeriodPayment.findUnique({where:{paymentIntentId:risk.paymentIntentId},
      include:{lot:{select:{userId:true,kind:true}},upgrade:{select:{lotId:true}},upgradeCommand:{select:{originalInvoiceId:true}}}}),
    prisma.platformBuilderPaymentRiskBarrier.findUnique({where:{paymentIntentId:risk.paymentIntentId}}),
  ]);
  if (!payment || payment.lotId!==risk.lotId || payment.lot.userId!==userId || payment.lot.kind!=="subscription" ||
      payment.chargeId!==risk.chargeId || payment.upgrade || payment.upgradeCommand ||
      !barrier || barrier.kind!=="refund" || barrier.chargeId!==risk.chargeId)
    throw Error("BUILDER_REFUND_REPLAY_CONFLICT");
  if (!wallet?.riskFrozenAt) return {kind:"not_restricted" as const};
  const frozenAt=wallet.riskFrozenAt;
  // Exact receipt scope is checked before any writes, including when the
  // Stripe refund's current charge linkage differs from historical evidence.
  const scoped:ZoeBuildStripeRiskDeps={...deps,
    async retrieveCharge(id) {
      if(id!==risk.chargeId)throw Error("BUILDER_REFUND_REPLAY_CONFLICT");
      const charge=await deps.retrieveCharge(id);
      if(charge.id!==risk.chargeId || charge.paymentIntentId!==risk.paymentIntentId ||
         charge.livemode!==receipt.livemode || !Number.isSafeInteger(charge.amount) ||
         BigInt(charge.amount)!==payment.amountMinor)throw Error("BUILDER_REFUND_REPLAY_CONFLICT");
      return charge;
    },
    async recordPaymentRisk(proof) {
      if(proof.stripeEventId!==eventId || proof.kind!=="refund" || proof.paymentIntentId!==risk.paymentIntentId ||
         proof.chargeId!==risk.chargeId)throw Error("BUILDER_REFUND_REPLAY_CONFLICT");
      // The exact immutable risk barrier was already verified above.
    },
    async findFundingLot(key) {
      if(key!==`stripe:zoebuild:pi:${risk.paymentIntentId}`)throw Error("BUILDER_REFUND_REPLAY_CONFLICT");
      const owner=await deps.findFundingLot(key);
      if(owner?.userId!==userId)throw Error("BUILDER_REFUND_REPLAY_CONFLICT");
      return owner;
    },
    async freezeRisk(proof) {
      // Unlike a newly arriving webhook, replay must not re-freeze a wallet
      // based on partial, unavailable or ambiguous current provider evidence.
      if(proof.confirmedFullRefund!==true)throw Error("BUILDER_REFUND_REPLAY_NOT_FULL");
      return freezeAiCreditWalletForVerifiedStripeRisk({client:prisma,...proof,
        historicalRefundReplay:{userId,lotId:risk.lotId,frozenAt}});
    },
  };
  const result=await reconcileZoeBuildStripeRiskEvent({event:{id:receipt.id,type:receipt.type,
    livemode:receipt.livemode,data:{object:{id:receipt.objectId}}},deps:scoped});
  if(result.kind!=="reconciled" && result.kind!=="frozen")throw Error("BUILDER_REFUND_REPLAY_NOT_FULL");
  return {kind:result.kind};
}

/** Called only for a signature-verified, mode-checked processed webhook.
 * Never sweep all wallets or modify the existing event receipt. */
export async function reconcileProcessedBuilderRefund(event: Stripe.Event): Promise<void> {
  if (event.type !== "charge.refunded" && !event.type.startsWith("refund.")) return;
  const risk = await prisma.aiCreditPaymentRiskEvent.findUnique({where:{eventKey:`stripe:zoebuild:risk:${event.id}`}});
  if (!risk || risk.kind !== "refund") return;
  const wallet = await prisma.aiCreditWallet.findUnique({where:{userId:risk.userId},select:{riskFrozenAt:true}});
  if (!wallet?.riskFrozenAt) return;
  try {
    await reconcileHistoricalBuilderRefund({userId:risk.userId,eventId:event.id});
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : error instanceof Error ? error.message : null;
    if (code === "BUILDER_REFUND_REPLAY_CONFLICT" || code === "BUILDER_REFUND_REPLAY_NOT_FULL" || code === "STRIPE_HISTORICAL_REFUND_REPLAY_CONFLICT") return;
    throw error; // retryable failures do not rewrite the already processed receipt
  }
}
