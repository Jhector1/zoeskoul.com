import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import { grantAiCreditLotInTransaction } from "../ai-credits/aiCreditLedger";
import { grantBuilderStoragePeriodInTransaction } from "./platformResourceLedger";
import type { BuilderInvoiceProof } from "./platformBuilderInvoiceEvidence";
import { assertBuilderPaymentRiskClearInTransaction } from "./platformBuilderPaymentRiskBarrier";
import { parseBuilderPackageDrafts, reviewBuilderPackageDrafts, type ReviewedBuilderPackage } from "./platformBuilderPlans";

/** Reconstruct the exact reviewed V1 snapshot, not JSONB property ordering.
 * This is not a provider lookup or a publication authorization. */
export function readReviewedBuilderCatalog(revision: {id:string;plans:unknown}): readonly ReviewedBuilderPackage[] {
  if (!Array.isArray(revision.plans)) throw Error("BUILDER_CATALOG_INVALID");
  const plans = revision.plans;
  const drafts = parseBuilderPackageDrafts(plans.map(p => ({key:p?.key,priceId:p?.priceId,monthlyCredits:p?.monthlyCredits,nativeStorageBytes:p?.nativeStorageBytes})));
  const canonical = reviewBuilderPackageDrafts({
    drafts,
    catalog:drafts.map(d=>({product:"builder_ai",tier:"subscription",priceId:d.priceId})),
    verifiedPrices:plans.map(p=>({id:p.priceId,active:true,currency:p.currency,unit_amount:p.unitAmountMinor,
      recurring:{interval:p.interval,interval_count:p.intervalCount},nickname:p.label})),
  });
  if (!isDeepStrictEqual(plans, canonical) || createHash("sha256").update(JSON.stringify(canonical)).digest("hex") !== revision.id)
    throw Error("BUILDER_CATALOG_INTEGRITY_INVALID");
  return canonical;
}

/** Internal preparation only. No public route calls this yet. The future
 * publication authority must first reverify Stripe prices and release gates.
 * A transaction either binds all three prices or none; previous bindings
 * cannot be overwritten. Stable price ordering avoids competing lock orders. */
export async function bindReviewedBuilderPrices(client:PrismaClient, revisionId:string) {
  return client.$transaction(tx=>bindReviewedBuilderPricesInTransaction(tx,revisionId),{isolationLevel:"ReadCommitted"});
}
export async function bindReviewedBuilderPricesInTransaction(tx:Prisma.TransactionClient,revisionId:string) {
    const revision=await tx.platformBuilderCatalogRevision.findUniqueOrThrow({where:{id:revisionId}});
    const plans=readReviewedBuilderCatalog(revision);
    const expected=plans.map(p=>({priceId:p.priceId,revisionId,packageKey:p.key})).sort((a,b)=>a.priceId < b.priceId ? -1 : a.priceId > b.priceId ? 1 : 0);
    await tx.platformBuilderCatalogPriceBinding.createMany({data:expected,skipDuplicates:true});
    const rows=await tx.platformBuilderCatalogPriceBinding.findMany({where:{priceId:{in:expected.map(p=>p.priceId)}}});
    if(rows.length!==expected.length || expected.some(e=>!rows.some(r=>r.priceId===e.priceId&&r.revisionId===e.revisionId&&r.packageKey===e.packageKey)))
      throw Error("BUILDER_PRICE_BINDING_CONFLICT");
    return expected;
}

/** Normalized evidence supplied ONLY by the future server-side Stripe invoice
 * verifier. The verifier must retrieve the invoice, all lines, subscription,
 * and payment/risk evidence in the correct Stripe environment. Never accept
 * this shape from the browser or directly from unverified webhook metadata. */
export type VerifiedBuilderPaidPeriod = Readonly<{
  invoiceId:string; subscriptionId:string; customerId:string; priceId:string;
  invoiceStatus:string; billingReason:string; currency:string;
  amountDueMinor:number; amountPaidMinor:number;
  periodStart:Date; periodEnd:Date; subscriptionPeriodStart:Date; subscriptionPeriodEnd:Date;
  quantity:number; proration:boolean; recurringLineCount:number;
}>;

export function projectBuilderMonthlyCreditGrant(input:{evidence:VerifiedBuilderPaidPeriod;plan:ReviewedBuilderPackage;now:Date}) {
  const {evidence:e,plan,now}=input;
  const times=[now,e.periodStart,e.periodEnd,e.subscriptionPeriodStart,e.subscriptionPeriodEnd].map(t=>t.getTime());
  if(times.some(t=>!Number.isFinite(t)) || !/^in_[A-Za-z0-9_]+$/.test(e.invoiceId) || !/^sub_[A-Za-z0-9_]+$/.test(e.subscriptionId) || !/^cus_[A-Za-z0-9_]+$/.test(e.customerId) ||
    e.priceId!==plan.priceId || e.currency!==plan.currency || plan.interval!=="month" || plan.intervalCount!==1 ||
    e.invoiceStatus!=="paid" || !["subscription_create","subscription_cycle"].includes(e.billingReason) ||
    !Number.isSafeInteger(e.amountDueMinor) || !Number.isSafeInteger(e.amountPaidMinor) || e.amountDueMinor<=0 || e.amountPaidMinor!==e.amountDueMinor || e.amountDueMinor!==plan.unitAmountMinor ||
    e.quantity!==1 || e.proration!==false || e.recurringLineCount!==1 ||
    times[1]!==times[3] || times[2]!==times[4] || times[2]-times[1]<28*86400000 || times[2]-times[1]>32*86400000 || times[1]>times[0])
    throw Error("BUILDER_PAID_PERIOD_INVALID");
  if(times[2]<=times[0]) return {kind:"expired" as const};
  // Period identity, not webhook/invoice identity: two notifications or
  // replacement invoices cannot grant the same subscription period twice.
  const digest=createHash("sha256").update(JSON.stringify([e.subscriptionId,e.periodStart.toISOString()])).digest("hex");
  return {kind:"grant" as const,sourceKey:`builder-period:${digest}`,units:plan.monthlyCreditUnits,expiresAt:e.periodEnd};
}

/** Internal verified monthly funding. Payment and credit lot commit together.
 * V1 supports USD only, matching the existing Stripe risk accounting authority.
 * Not exposed to checkout or webhooks until payment-risk acceptance. */
export async function fulfillVerifiedBuilderMonthlyCredits(input:{client:PrismaClient;proof:BuilderInvoiceProof;now?:Date}) {
  const {client,proof}=input, {evidence}=proof;
  const now=input.now??new Date();
  for(const [value,prefix] of [[proof.invoicePaymentId,"inpay_"],[proof.paymentIntentId,"pi_"],[proof.chargeId,"ch_"]] as const) {
    if(typeof value!=="string" || value.length>160 || !value.startsWith(prefix) || value.length===prefix.length || !/^[A-Za-z0-9_]+$/.test(value))
      throw Error("BUILDER_PAYMENT_IDENTITY_INVALID");
  }
  if(evidence.currency!=="usd") throw Error("BUILDER_PAYMENT_CURRENCY_UNSUPPORTED");
  return client.$transaction(async tx=>{
    await assertBuilderPaymentRiskClearInTransaction(tx, proof.paymentIntentId);
    // Lock the current subscription AND owner while verifying the local entitlement.
    // Shared row locks allow concurrent reads but block ownership/status changes.
    const owners=await tx.$queryRaw<Array<{userId:string}>>`SELECT s."userId" FROM "Subscription" s JOIN "User" u ON u.id=s."userId" WHERE s."stripeSubscriptionId"=${evidence.subscriptionId} FOR SHARE OF s,u`;
    const [binding,subscription]=await Promise.all([
      tx.platformBuilderCatalogPriceBinding.findUnique({where:{priceId:evidence.priceId},include:{revision:true}}),
      tx.subscription.findUnique({where:{stripeSubscriptionId:evidence.subscriptionId},include:{user:{select:{stripeCustomerId:true}}}}),
    ]);
    if(!binding) throw Error("BUILDER_PRICE_NOT_BOUND");
    if(owners.length!==1 || !subscription || owners[0].userId!==subscription.userId || subscription.billingProduct!=="builder_ai" || subscription.priceId!==evidence.priceId || subscription.status!=="active" ||
      subscription.stripeCustomerId!==evidence.customerId || subscription.user.stripeCustomerId!==evidence.customerId ||
      subscription.currentPeriodEnd?.getTime()!==evidence.periodEnd.getTime()) throw Error("BUILDER_PAID_PERIOD_OWNERSHIP_INVALID");
    const plan=readReviewedBuilderCatalog(binding.revision).find(p=>p.priceId===binding.priceId&&p.key===binding.packageKey);
    if(!plan) throw Error("BUILDER_PRICE_BINDING_INVALID");
    const decision=projectBuilderMonthlyCreditGrant({evidence,plan,now});
    if(decision.kind==="expired") return decision;
    const upgradeCollision=await tx.platformBuilderUpgradePayment.findFirst({where:{OR:[{invoiceId:evidence.invoiceId},{invoicePaymentId:proof.invoicePaymentId},{paymentIntentId:proof.paymentIntentId},{chargeId:proof.chargeId}]}});
    if(upgradeCollision)throw Error("BUILDER_PERIOD_PAYMENT_CONFLICT");
    const grant=await grantAiCreditLotInTransaction(tx,{userId:subscription.userId,sourceKey:decision.sourceKey,
      units:decision.units,expiresAt:decision.expiresAt,kind:"subscription",origin:"verified-subscription-period",now});
    const payment={lotId:grant.id,invoiceId:evidence.invoiceId,invoicePaymentId:proof.invoicePaymentId,paymentIntentId:proof.paymentIntentId,chargeId:proof.chargeId,
      subscriptionId:evidence.subscriptionId,customerId:evidence.customerId,priceId:evidence.priceId,periodStart:evidence.periodStart,periodEnd:evidence.periodEnd,amountMinor:BigInt(evidence.amountPaidMinor)};
    // No silent replacement of a previously bound payment. A conflicting
    // payment/period is a manual reconciliation case, not a second grant.
    if(grant.created) await tx.platformBuilderPeriodPayment.createMany({data:[payment],skipDuplicates:true});
    const stored=await tx.platformBuilderPeriodPayment.findUnique({where:{lotId:grant.id}});
    if(!stored || Object.entries(payment).some(([key,value])=>!isDeepStrictEqual(stored[key as keyof typeof payment],value)))
      throw Error("BUILDER_PERIOD_PAYMENT_CONFLICT");
    await grantBuilderStoragePeriodInTransaction(tx,{userId:subscription.userId,lotId:grant.id,totalBytes:BigInt(plan.nativeStorageBytes),
      startsAt:evidence.periodStart,endsAt:evidence.periodEnd,created:grant.created});
    return {kind:"fulfilled" as const,...grant};
  },{isolationLevel:"ReadCommitted"});
}
