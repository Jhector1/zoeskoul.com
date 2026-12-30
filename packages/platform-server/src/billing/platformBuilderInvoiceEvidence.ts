import type { VerifiedBuilderPaidPeriod } from "./platformBuilderPaidPeriod";
import { checkPlatformStripeEventEnvironment } from "./platformStripeEventEnvironment";
import { verifiedStripePlatformProduct, stripePriceProductId } from "./platformStripeProductIdentity";
import type { PlatformPriceRecord } from "./productCatalog";
import type { ReviewedBuilderPackage } from "./platformBuilderPlans";
import {verifiedHostedStripeInvoiceUrl} from "./platformBillingRequest";

// Provider responses enter as unknown: missing fields, pagination or a changed
// Stripe response shape must never turn into a successful financial grant.
type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("BUILDER_INVOICE_EVIDENCE_INVALID");
  return value as RecordValue;
}
function assert(value: unknown): asserts value {
  if (!value) throw Error("BUILDER_INVOICE_EVIDENCE_INVALID");
}
function id(value: unknown, prefix: string): string {
  const raw = typeof value === "string" ? value : record(value).id;
  assert(typeof raw === "string" && raw.startsWith(prefix) && /^[A-Za-z0-9_]+$/.test(raw) && raw.length > prefix.length && raw.length <= 160);
  return raw;
}
function single(list: unknown): RecordValue {
  const r = record(list);
  assert(r.has_more === false && Array.isArray(r.data) && r.data.length === 1);
  return record(r.data[0]);
}
function positiveMinor(value: unknown): number {
  assert(typeof value === "number" && Number.isSafeInteger(value) && value > 0);
  return value;
}
function date(value: unknown): Date {
  const seconds = positiveMinor(value);
  const result = new Date(seconds * 1000);
  assert(Number.isFinite(result.getTime()));
  return result;
}

export type BuilderInvoiceProviderReader = Readonly<{
  retrieveInvoice(id: string): Promise<unknown>;
  listInvoiceLines(id: string): Promise<unknown>;
  listInvoicePayments(id: string): Promise<unknown>;
  retrieveSubscription(id: string): Promise<unknown>;
  retrievePaymentIntent(id: string): Promise<unknown>;
}>;
export type BuilderInvoiceProof = Readonly<{
  evidence: VerifiedBuilderPaidPeriod;
  invoicePaymentId: string;
  paymentIntentId: string;
  chargeId: string;
}>;

/** Read-only, current provider evidence for a simple paid monthly period.
 * The caller must be a server-side authority, never a public grant endpoint.
 * No checkout, payment, grant or database mutation is performed here. Multi-
 * payment, credit-balance, out-of-band and discounted/taxed invoices are not
 * supported by this deliberately narrow first release. */
export async function verifyBuilderInvoiceEvidence(input: Readonly<{
  invoiceId: string;
  secretKey: string | undefined;
  catalog: readonly PlatformPriceRecord[];
  builderProductIds: ReadonlySet<string>;
  reader: BuilderInvoiceProviderReader;
}>): Promise<BuilderInvoiceProof> {
  return verifyRecurringInvoiceEvidence(input, ({priceId,productId,interval,metadata:meta}) =>
    interval==="month" && verifiedStripePlatformProduct({priceId,stripeProductId:productId,
      subscriptionProductHint:typeof meta.billingProduct === "string" ? meta.billingProduct : null,
      catalog:input.catalog,builderProductIds:input.builderProductIds}) === "builder_ai");
}

// Product policy is supplied by the admitted caller. All funding checks below are shared.
export async function verifyRecurringInvoiceEvidence(input: Readonly<{
  invoiceId:string; secretKey:string|undefined; reader:BuilderInvoiceProviderReader;
}>, approve:(terms:{priceId:string;productId:string;interval:unknown;metadata:RecordValue;
 customerId:string;subscriptionId:string;amount:number;currency:string})=>boolean):Promise<BuilderInvoiceProof>{
  const {reader, secretKey} = input;
  const invoiceId = id(input.invoiceId, "in_");
  assert(secretKey?.startsWith("sk_test_") || secretKey?.startsWith("sk_live_"));
  const checkMode = (r: RecordValue) => assert(checkPlatformStripeEventEnvironment({secretKey,event:{livemode:r.livemode}}) === "accepted");
  const invoice = record(await reader.retrieveInvoice(invoiceId));
  checkMode(invoice);
  assert(invoice.object === "invoice" && invoice.id === invoiceId && invoice.status === "paid" && invoice.collection_method === "charge_automatically");
  assert(invoice.billing_reason === "subscription_create" || invoice.billing_reason === "subscription_cycle");
  const amount = positiveMinor(invoice.amount_due);
  assert(invoice.amount_paid === amount && invoice.amount_remaining === 0 && invoice.total === amount);
  const currency = invoice.currency;
  assert(typeof currency === "string" && /^[a-z]{3}$/.test(currency));
  const customerId = id(invoice.customer, "cus_");
  const parent = record(invoice.parent);
  assert(parent.type === "subscription_details");
  const subscriptionId = id(record(parent.subscription_details).subscription, "sub_");
  const [lines, payments, subValue] = await Promise.all([
    reader.listInvoiceLines(invoiceId), reader.listInvoicePayments(invoiceId), reader.retrieveSubscription(subscriptionId),
  ]);
  const line = single(lines), payment = single(payments), sub = record(subValue);
  checkMode(line); checkMode(payment); checkMode(sub);
  assert(line.object === "line_item" && line.amount === amount && line.currency === currency && line.quantity === 1);
  const lineParent = record(line.parent);
  assert(lineParent.type === "subscription_item_details");
  const details = record(lineParent.subscription_item_details);
  assert(details.proration === false && id(details.subscription,"sub_") === subscriptionId);
  const itemId = id(details.subscription_item,"si_");
  const pricing = record(line.pricing);
  assert(pricing.type === "price_details");
  const priceDetails = record(pricing.price_details);
  const priceId = id(priceDetails.price,"price_");
  const productId = id(priceDetails.product,"prod_");
  assert(sub.object === "subscription" && sub.id === subscriptionId && sub.status === "active" && id(sub.customer,"cus_") === customerId);
  const item = single(sub.items);
  assert(item.id === itemId && item.quantity === 1);
  const price = record(item.price), recurring = record(price.recurring);
  checkMode(price);
  assert(price.id === priceId && stripePriceProductId(price.product) === productId && price.currency === currency && price.unit_amount === amount && recurring.interval_count === 1);
  const meta = record(sub.metadata);
  assert(approve({priceId,productId,interval:recurring.interval,metadata:meta,customerId,subscriptionId,amount,currency}));
  const period = record(line.period);
  const periodStart = date(period.start), periodEnd = date(period.end);
  const subscriptionPeriodStart = date(item.current_period_start), subscriptionPeriodEnd = date(item.current_period_end);
  assert(periodStart.getTime() === subscriptionPeriodStart.getTime() && periodEnd.getTime() === subscriptionPeriodEnd.getTime() && periodEnd > periodStart);
  const paymentProof=await verifyInvoicePayment({reader,checkMode,payment,invoiceId,customerId,currency,amount});
  return {...paymentProof,evidence:{invoiceId,subscriptionId,customerId,priceId,invoiceStatus:"paid",billingReason:invoice.billing_reason,currency,amountDueMinor:amount,amountPaidMinor:amount,periodStart,periodEnd,subscriptionPeriodStart,subscriptionPeriodEnd,quantity:1,proration:false,recurringLineCount:1}};
}

// Both ordinary renewals and upgrades require the same independent payment,
// captured charge, ownership and refund/dispute checks.
async function verifyInvoicePayment(input:{reader:BuilderInvoiceProviderReader;checkMode:(r:RecordValue)=>void;
  payment:RecordValue;invoiceId:string;customerId:string;currency:string;amount:number}) {
  const {reader,checkMode,payment,invoiceId,customerId,currency,amount}=input;
  const invoicePaymentId = id(payment.id,"inpay_");
  assert(payment.object === "invoice_payment" && id(payment.invoice,"in_") === invoiceId && payment.status === "paid" && payment.amount_paid === amount && payment.amount_requested === amount && payment.currency === currency);
  const paymentDetails = record(payment.payment);
  assert(paymentDetails.type === "payment_intent");
  const paymentIntentId = id(paymentDetails.payment_intent,"pi_");
  const intent = record(await reader.retrievePaymentIntent(paymentIntentId));
  checkMode(intent);
  assert(intent.object === "payment_intent" && intent.id === paymentIntentId && id(intent.customer,"cus_") === customerId && intent.status === "succeeded" && intent.currency === currency && intent.amount === amount && intent.amount_received === amount);
  const charge = record(intent.latest_charge);
  checkMode(charge);
  const chargeId = id(charge.id,"ch_");
  assert(charge.object === "charge" && id(charge.payment_intent,"pi_") === paymentIntentId && id(charge.customer,"cus_") === customerId && charge.currency === currency && charge.amount === amount && charge.amount_captured === amount && charge.status === "succeeded" && charge.paid === true && charge.captured === true && charge.refunded === false && charge.disputed === false && charge.amount_refunded === 0);
  return {invoicePaymentId,paymentIntentId,chargeId};
}

/** The expected change must come from a persisted server-authorized quote and
 * original paid-period record, never from a browser or webhook metadata alone.
 * Times are integer Stripe epoch seconds. No grant or Stripe mutation here. */
export type BuilderUpgradeExpectation=Readonly<{
  userId:string; customerId:string; subscriptionId:string; itemId:string;
  originalInvoiceId:string; productId:string; current:ReviewedBuilderPackage; target:ReviewedBuilderPackage;
  periodStart:number; periodEnd:number; prorationDate:number; expectedAmountMinor:number;
}>;
export type BuilderUpgradeProof=Readonly<{
  invoiceId:string; invoicePaymentId:string; paymentIntentId:string; chargeId:string;
  subscriptionId:string; customerId:string; itemId:string; originalInvoiceId:string;
  currentPriceId:string; targetPriceId:string; amountMinor:number; currency:string;
  periodStart:Date; periodEnd:Date; prorationDate:Date;
}>;

type UpgradeEvidenceInput=Readonly<{
  invoiceId:string;secretKey:string|undefined;catalog:readonly PlatformPriceRecord[];
  builderProductIds:ReadonlySet<string>;reader:Pick<BuilderInvoiceProviderReader,"retrieveInvoice"|"listInvoiceLines">;expected:BuilderUpgradeExpectation;
}>;

/** Both the recovery link and the paid settlement require the same immutable
 * original invoice, amount, product, item, prices and exact proration lines. */
async function verifyUpgradeInvoiceTerms(input:UpgradeEvidenceInput,status:"open"|"paid") {
  const {expected:e}=input;
  const invoiceId=id(input.invoiceId,"in_");
  assert(invoiceId!==id(e.originalInvoiceId,"in_") && e.userId.trim());
  const customerId=id(e.customerId,"cus_"),subscriptionId=id(e.subscriptionId,"sub_"),itemId=id(e.itemId,"si_");
  const productId=id(e.productId,"prod_");
  const currentPriceId=id(e.current.priceId,"price_"),targetPriceId=id(e.target.priceId,"price_");
  const currency=e.current.currency;
  const amount=positiveMinor(e.expectedAmountMinor);
  const start=date(e.periodStart),end=date(e.periodEnd),proration=date(e.prorationDate);
  assert(currency==="usd" && e.target.currency===currency && currentPriceId!==targetPriceId &&
    e.current.interval==="month" && e.target.interval==="month" && e.current.intervalCount===1 && e.target.intervalCount===1 &&
    e.target.unitAmountMinor>e.current.unitAmountMinor && amount<=e.target.unitAmountMinor-e.current.unitAmountMinor+1 &&
    e.periodStart<=e.prorationDate && e.prorationDate<e.periodEnd && e.periodEnd-e.periodStart>=28*86400 && e.periodEnd-e.periodStart<=32*86400);
  for(const priceId of [currentPriceId,targetPriceId]) assert(verifiedStripePlatformProduct({priceId,stripeProductId:productId,
    subscriptionProductHint:"builder_ai",catalog:input.catalog,builderProductIds:input.builderProductIds})==="builder_ai");
  const checkMode=(r:RecordValue)=>assert(checkPlatformStripeEventEnvironment({secretKey:input.secretKey,event:{livemode:r.livemode}})==="accepted");
  const noAdjustments=(r:RecordValue,key:string)=>assert(Array.isArray(r[key]) && r[key].length===0);
  const invoice=record(await input.reader.retrieveInvoice(invoiceId)); checkMode(invoice);
  assert(invoice.object==="invoice" && invoice.id===invoiceId && invoice.status===status &&
    invoice.billing_reason==="subscription_update" && invoice.collection_method==="charge_automatically" &&
    invoice.currency===currency && id(invoice.customer,"cus_")===customerId && invoice.starting_balance===0 &&
    invoice.amount_due===amount && invoice.amount_paid===(status==="paid"?amount:0) && invoice.amount_remaining===(status==="paid"?0:amount) && invoice.total===amount &&
    record(invoice.automatic_tax).enabled===false);
  noAdjustments(invoice,"total_discount_amounts");noAdjustments(invoice,"total_taxes");
  const parent=record(invoice.parent);
  assert(parent.type==="subscription_details" && id(record(parent.subscription_details).subscription,"sub_")===subscriptionId);
  return {invoice,invoiceId,customerId,subscriptionId,itemId,productId,currentPriceId,targetPriceId,currency,amount,start,end,proration,checkMode};
}

function verifyUpgradeInvoiceLines(e:BuilderUpgradeExpectation,terms:Awaited<ReturnType<typeof verifyUpgradeInvoiceTerms>>,lineValue:unknown){
  const {subscriptionId,itemId,productId,currentPriceId,targetPriceId,currency,amount,checkMode}=terms;
  const noAdjustments=(r:RecordValue,key:string)=>assert(Array.isArray(r[key]) && r[key].length===0);
  const lines=record(lineValue);
  assert(lines.has_more===false && Array.isArray(lines.data) && lines.data.length===2);
  let credit:number|undefined,debit:number|undefined;
  for(const value of lines.data) {
    const line=record(value);checkMode(line);
    assert(line.object==="line_item" && line.currency===currency && line.quantity===1 && typeof line.amount==="number" && Number.isSafeInteger(line.amount));
    noAdjustments(line,"discount_amounts");noAdjustments(line,"taxes");
    const lp=record(line.parent),details=record(lp.subscription_item_details),pricing=record(line.pricing),period=record(line.period);
    assert(lp.type==="subscription_item_details" && details.proration===true && id(details.subscription,"sub_")===subscriptionId &&
      id(details.subscription_item,"si_")===itemId && pricing.type==="price_details" && period.start===e.prorationDate && period.end===e.periodEnd);
    const price=record(pricing.price_details);
    assert(id(price.product,"prod_")===productId);
    if(price.price===currentPriceId && credit===undefined && line.amount<=0 && line.amount>=-e.current.unitAmountMinor) {
      const credited=record(details.proration_details).credited_items;
      // Require the original paid invoice, not a credit from a different period.
      assert(id(record(credited).invoice,"in_")===e.originalInvoiceId);
      credit=line.amount;
    } else if(price.price===targetPriceId && debit===undefined && line.amount>0 && line.amount<=e.target.unitAmountMinor) {
      debit=line.amount;
    } else throw Error("BUILDER_INVOICE_EVIDENCE_INVALID");
  }
  assert(credit!==undefined && debit!==undefined && debit+credit===amount);
}

/** Verify the completed same-item, same-cycle upgrade, not its preview. The
 * existing monthly verifier continues to reject subscription_update invoices.
 * Only simple positive, single-payment invoices in the configured mode are accepted. */
export async function verifyBuilderUpgradeInvoiceEvidence(input:UpgradeEvidenceInput & Readonly<{reader:BuilderInvoiceProviderReader}>):Promise<BuilderUpgradeProof> {
  const {reader,expected:e}=input;
  const terms=await verifyUpgradeInvoiceTerms(input,"paid");
  const {invoiceId,customerId,subscriptionId,itemId,productId,currentPriceId,targetPriceId,currency,amount,start,end,proration,checkMode}=terms;
  const [lineValue,paymentValue,subValue]=await Promise.all([reader.listInvoiceLines(invoiceId),reader.listInvoicePayments(invoiceId),reader.retrieveSubscription(subscriptionId)]);
  verifyUpgradeInvoiceLines(e,terms,lineValue);
  const sub=record(subValue),payment=single(paymentValue);
  checkMode(sub);checkMode(payment);
  assert(sub.object==="subscription" && sub.id===subscriptionId && sub.status==="active" && id(sub.customer,"cus_")===customerId &&
    sub.pending_update===null && sub.schedule===null && sub.cancel_at_period_end===false && sub.cancel_at===null && sub.pause_collection===null);
  const meta=record(sub.metadata);assert(meta.userId===e.userId && meta.billingProduct==="builder_ai");
  const item=single(sub.items),price=record(item.price),recurring=record(price.recurring);checkMode(price);
  assert(item.id===itemId && item.quantity===1 && item.current_period_start===e.periodStart && item.current_period_end===e.periodEnd &&
    price.id===targetPriceId && stripePriceProductId(price.product)===productId && price.currency===currency &&
    price.unit_amount===e.target.unitAmountMinor && recurring.interval==="month" && recurring.interval_count===1);
  const paymentProof=await verifyInvoicePayment({reader,checkMode,payment,invoiceId,customerId,currency,amount});
  return {...paymentProof,invoiceId,subscriptionId,customerId,itemId,originalInvoiceId:e.originalInvoiceId,currentPriceId,targetPriceId,
    amountMinor:amount,currency,periodStart:start,periodEnd:end,prorationDate:proration};
}

/** Read-only recovery of an existing unpaid upgrade. This returns a hosted
 * payment link, never proof of payment, a new charge or an entitlement. */
export async function verifyBuilderPendingUpgradeRecovery(input:UpgradeEvidenceInput & Readonly<{subscription:unknown;now?:Date}>) {
  const {expected:e}=input;
  const terms=await verifyUpgradeInvoiceTerms(input,"open");
  const {invoice,invoiceId,customerId,subscriptionId,itemId,productId,currentPriceId,targetPriceId,currency,amount,checkMode}=terms;
  verifyUpgradeInvoiceLines(e,terms,await input.reader.listInvoiceLines(invoiceId));
  const sub=record(input.subscription);checkMode(sub);
  const now=(input.now??new Date()).getTime();
  assert(sub.object==="subscription" && sub.id===subscriptionId && sub.status==="active" && id(sub.customer,"cus_")===customerId &&
    id(sub.latest_invoice,"in_")===invoiceId && sub.schedule===null && sub.cancel_at_period_end===false && sub.cancel_at===null && sub.pause_collection===null);
  const meta=record(sub.metadata);assert(meta.userId===e.userId && meta.billingProduct==="builder_ai");
  const item=single(sub.items),price=record(item.price),recurring=record(price.recurring);checkMode(price);
  assert(item.id===itemId && item.quantity===1 && item.current_period_start===e.periodStart && item.current_period_end===e.periodEnd &&
    price.id===currentPriceId && stripePriceProductId(price.product)===productId && price.currency===currency &&
    price.unit_amount===e.current.unitAmountMinor && recurring.interval==="month" && recurring.interval_count===1);
  const pending=record(sub.pending_update),expires=date(pending.expires_at);
  assert(Number.isFinite(now) && now>=e.prorationDate*1000 && now<e.periodEnd*1000 && expires.getTime()>now);
  assert(Array.isArray(pending.subscription_items) && pending.subscription_items.length===1);
  const pendingItem=record(pending.subscription_items[0]);
  assert(pendingItem.id===itemId && pendingItem.quantity===1 && id(pendingItem.price,"price_")===targetPriceId);
  const paymentUrl=verifiedHostedStripeInvoiceUrl(invoice.hosted_invoice_url);
  assert(paymentUrl);
  return {kind:"pending_payment",current:e.current.key,target:e.target.key,amountMinor:amount,currency,expiresAt:expires.toISOString(),paymentUrl} as const;
}
