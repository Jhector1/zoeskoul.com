import {isDeepStrictEqual} from "node:util";
import type {PrismaClient} from "@zoeskoul/db";
import {grantAiCreditLotInTransaction} from "../ai-credits/aiCreditLedger";
import {grantBuilderStoragePeriodInTransaction} from "./platformResourceLedger";
import {assertBuilderPaymentRiskClearInTransaction} from "./platformBuilderPaymentRiskBarrier";
import {readReviewedBuilderCatalog} from "./platformBuilderPaidPeriod";
import type {BuilderUpgradeExpectation,BuilderUpgradeProof} from "./platformBuilderInvoiceEvidence";
import {positiveInteger} from "../ai-credits/creditMath";

/** Proposed pilot economics: preserve already issued credits; fund only the
 * remaining-time fraction of the monthly allowance difference. Full target
 * storage is a replacement ceiling, never an additive grant. No ledger writes.
 * The caller must separately verify ownership, quote, binding and payment risk
 * in the settlement transaction, and persist a unique upgrade payment record. */
export function projectBuilderUpgradeSettlement(input:Readonly<{
  proof:BuilderUpgradeProof;expected:BuilderUpgradeExpectation;now:Date;
}>) {
  const {proof:p,expected:e,now}=input;
  const start=p.periodStart.getTime(),end=p.periodEnd.getTime(),at=p.prorationDate.getTime();
  if(![start,end,at,now.getTime()].every(Number.isSafeInteger)||start>at||at>=end||now.getTime()<at||now.getTime()>=end||
    start!==e.periodStart*1000||end!==e.periodEnd*1000||at!==e.prorationDate*1000||
    p.subscriptionId!==e.subscriptionId||p.customerId!==e.customerId||p.itemId!==e.itemId||p.originalInvoiceId!==e.originalInvoiceId||
    p.currentPriceId!==e.current.priceId||p.targetPriceId!==e.target.priceId||p.amountMinor!==e.expectedAmountMinor||
    p.currency!==e.current.currency||p.currency!==e.target.currency||!Number.isSafeInteger(p.amountMinor)||p.amountMinor<=0||
    ["basic","intermediate","advanced"].indexOf(e.target.key)<=["basic","intermediate","advanced"].indexOf(e.current.key)||e.target.unitAmountMinor<=e.current.unitAmountMinor) throw Error("BUILDER_UPGRADE_SETTLEMENT_INVALID");
  const quantities=[e.current.monthlyCreditUnits,e.target.monthlyCreditUnits,e.current.nativeStorageBytes,e.target.nativeStorageBytes];
  if(quantities.some(v=>!(/^[1-9][0-9]{0,18}$/).test(v)))throw Error("BUILDER_UPGRADE_SETTLEMENT_INVALID");
  const currentUnits=positiveInteger(e.current.monthlyCreditUnits,"CURRENT_UNITS"),targetUnits=positiveInteger(e.target.monthlyCreditUnits,"TARGET_UNITS");
  const currentBytes=positiveInteger(e.current.nativeStorageBytes,"CURRENT_BYTES"),targetBytes=positiveInteger(e.target.nativeStorageBytes,"TARGET_BYTES");
  if(targetUnits<=currentUnits||targetBytes<=currentBytes)throw Error("BUILDER_UPGRADE_SETTLEMENT_INVALID");
  const additionalCreditUnits=(targetUnits-currentUnits)*BigInt(end-at)/BigInt(end-start);
  return {additionalCreditUnits, targetStorageBytes:targetBytes, expiresAt:new Date(end),
    // Stable identity for repeated delivery of the same verified upgrade invoice.
    sourceKey:`builder-upgrade:${p.invoiceId}`} as const;
}

/** Internal settlement only, after independent Stripe verification. The immutable
 * command must bind the exact quote before settlement. One upgrade per period. */
export async function fulfillVerifiedBuilderUpgrade(input:Readonly<{
  client:PrismaClient; proof:BuilderUpgradeProof; expected:BuilderUpgradeExpectation; now?:Date;
}>) {
  const {client,proof:p,expected:e}=input,now=input.now??new Date();
  const decision=projectBuilderUpgradeSettlement({proof:p,expected:e,now});
  if(decision.additionalCreditUnits<=0n)throw Error("BUILDER_UPGRADE_ZERO_CREDIT_DIFFERENCE");
  for(const [value,prefix] of [[p.invoiceId,"in_"],[p.originalInvoiceId,"in_"],[p.invoicePaymentId,"inpay_"],[p.paymentIntentId,"pi_"],[p.chargeId,"ch_"],[p.itemId,"si_"]] as const){
    if(typeof value!=="string"||value.length>140||value.length===prefix.length||!value.startsWith(prefix)||!/^[A-Za-z0-9_]+$/.test(value))throw Error("BUILDER_UPGRADE_PAYMENT_ID_INVALID");
  }
  if(p.invoiceId===p.originalInvoiceId||p.currency!=="usd")throw Error("BUILDER_UPGRADE_PAYMENT_ID_INVALID");
  return client.$transaction(async tx=>{
    const original=await tx.platformBuilderPeriodPayment.findUnique({where:{invoiceId:p.originalInvoiceId},include:{lot:true,upgradeCommand:true}});
    if(!original||original.subscriptionId!==p.subscriptionId||original.customerId!==p.customerId||original.priceId!==p.currentPriceId||original.periodStart.getTime()!==p.periodStart.getTime()||original.periodEnd.getTime()!==p.periodEnd.getTime()||original.lot.userId!==e.userId||original.lot.kind!=="subscription"||original.lot.expiresAt?.getTime()!==p.periodEnd.getTime())throw Error("BUILDER_UPGRADE_ORIGINAL_PAYMENT_INVALID");
    const command=original.upgradeCommand;
    if(!command||command.itemId!==p.itemId||command.productId!==e.productId||command.targetPriceId!==p.targetPriceId||command.prorationDate.getTime()!==p.prorationDate.getTime()||command.amountMinor!==BigInt(p.amountMinor))throw Error("BUILDER_UPGRADE_COMMAND_REQUIRED");
    if(original.paymentIntentId===p.paymentIntentId)throw Error("BUILDER_UPGRADE_PAYMENT_ID_INVALID");
    // Both funding identities are fenced before locking the subscription, wallet
    // or storage. This prevents a refund recorded before settlement from funding.
    for(const id of [original.paymentIntentId,p.paymentIntentId].sort())await assertBuilderPaymentRiskClearInTransaction(tx,id);
    const owners=await tx.$queryRaw<Array<{userId:string}>>`SELECT s."userId" FROM "Subscription" s JOIN "User" u ON u.id=s."userId" WHERE s."stripeSubscriptionId"=${p.subscriptionId} FOR UPDATE OF s FOR SHARE OF u`;
    const subscription=await tx.subscription.findUnique({where:{stripeSubscriptionId:p.subscriptionId},include:{user:{select:{stripeCustomerId:true}}}});
    if(owners.length!==1||owners[0]?.userId!==e.userId||!subscription||subscription.userId!==e.userId||subscription.billingProduct!=="builder_ai"||subscription.status!=="active"||subscription.priceId!==p.targetPriceId||subscription.stripeCustomerId!==p.customerId||subscription.user.stripeCustomerId!==p.customerId||subscription.currentPeriodEnd?.getTime()!==p.periodEnd.getTime())throw Error("BUILDER_UPGRADE_OWNERSHIP_INVALID");
    const [currentBinding,targetBinding]=await Promise.all([p.currentPriceId,p.targetPriceId].map(priceId=>tx.platformBuilderCatalogPriceBinding.findUnique({where:{priceId},include:{revision:true}})));
    if(!currentBinding||!targetBinding)throw Error("BUILDER_UPGRADE_BINDING_INVALID");
    const current=readReviewedBuilderCatalog(currentBinding.revision).find(x=>x.priceId===p.currentPriceId&&x.key===currentBinding.packageKey),target=readReviewedBuilderCatalog(targetBinding.revision).find(x=>x.priceId===p.targetPriceId&&x.key===targetBinding.packageKey);
    if(!current||!target||!isDeepStrictEqual(current,e.current)||!isDeepStrictEqual(target,e.target)||original.amountMinor!==BigInt(current.unitAmountMinor)||original.lot.grantedUnits!==BigInt(current.monthlyCreditUnits))throw Error("BUILDER_UPGRADE_BINDING_INVALID");
    const originalStorage=await tx.platformResourceGrant.findUnique({where:{sourceKey:`builder-storage-period:${original.lotId}`}});
    if(!originalStorage||originalStorage.userId!==e.userId||originalStorage.resource!=="build_managed_binary_bytes"||originalStorage.revokedAt||originalStorage.units!==BigInt(current.nativeStorageBytes)||originalStorage.startsAt.getTime()!==p.periodStart.getTime()||originalStorage.endsAt?.getTime()!==p.periodEnd.getTime())throw Error("BUILDER_UPGRADE_ORIGINAL_STORAGE_INVALID");
    const collision=await tx.platformBuilderPeriodPayment.findFirst({where:{OR:[{invoiceId:p.invoiceId},{invoicePaymentId:p.invoicePaymentId},{paymentIntentId:p.paymentIntentId},{chargeId:p.chargeId}]}});
    if(collision||await tx.aiCreditLot.findUnique({where:{sourceKey:`stripe:zoebuild:pi:${p.paymentIntentId}`}}))throw Error("BUILDER_UPGRADE_PAYMENT_CONFLICT");
    const prior=await tx.platformBuilderUpgradePayment.findUnique({where:{originalInvoiceId:p.originalInvoiceId}});
    if(prior&&prior.invoiceId!==p.invoiceId)throw Error("BUILDER_UPGRADE_PERIOD_ALREADY_CHANGED");
    const grant=await grantAiCreditLotInTransaction(tx,{userId:e.userId,sourceKey:decision.sourceKey,units:decision.additionalCreditUnits.toString(),expiresAt:decision.expiresAt,kind:"subscription",origin:"verified-subscription-period",now});
    const payment={lotId:grant.id,originalInvoiceId:p.originalInvoiceId,invoiceId:p.invoiceId,invoicePaymentId:p.invoicePaymentId,paymentIntentId:p.paymentIntentId,chargeId:p.chargeId,itemId:p.itemId,targetPriceId:p.targetPriceId,prorationDate:p.prorationDate,amountMinor:BigInt(p.amountMinor)};
    if(grant.created)await tx.platformBuilderUpgradePayment.create({data:payment});
    const stored=await tx.platformBuilderUpgradePayment.findUnique({where:{lotId:grant.id}});
    if(!stored||Object.entries(payment).some(([key,value])=>!isDeepStrictEqual(stored[key as keyof typeof payment],value)))throw Error("BUILDER_UPGRADE_PAYMENT_CONFLICT");
    await grantBuilderStoragePeriodInTransaction(tx,{userId:e.userId,lotId:grant.id,totalBytes:decision.targetStorageBytes,startsAt:p.prorationDate,endsAt:decision.expiresAt,created:grant.created});
    return {kind:"fulfilled" as const,...grant};
  },{isolationLevel:"ReadCommitted"});
}
