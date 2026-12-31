import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {expectedDatabaseLogin} from "@zoeskoul/app-config/accounts";
import "server-only";
import {assertBuilderStripeEnvironment,assertBuilderStagingBillingDatabase,isBuilderStagingBilling,isBuilderStagingBillingConfigured} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
import {readBuilderPaidAccess} from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import {assertSimpleDowngradeSubscription,buildDowngradeScheduleUpdate,assertScheduledDowngrade} from "@/lib/billing/v1DowngradeSchedule";
import {projectV1UpgradeProration} from "@/lib/billing/v1UpgradeProration";
import {verifyBuilderPendingUpgradeRecovery,type BuilderUpgradeExpectation} from "@zoeskoul/platform-server/billing/platformBuilderInvoiceEvidence";
import {reserveBuilderUpgradeCommand,readBuilderUpgradeCommand,reserveBuilderDowngradeCommand,readBuilderDowngradePeriod,matchesBuilderDowngradeCommand,type BuilderDowngradeExpectation} from "@zoeskoul/platform-server/billing/platformBuilderUpgradeCommand";
import type {PlanChangeReview} from "@/lib/billing/v1PlanChangeReview";
import {projectV1PlanChangeReview,projectV1UpgradeConfirmation,projectV1DowngradeConfirmation,builderDowngradeConfirmationAllowed,localPlanChangeAcceptanceAllowed,builderPlanChangeRevision,builderUpgradeConfirmationAllowed,paidDowngradeTarget,projectVerifiedPeriodEndCancellation,type PlanChangeTarget,type ScheduleStatus} from "@/lib/billing/v1PlanChangeReview";
import { authorizeBuilderV1TestCheckout,builderV1FreeCheckoutAcceptanceAllowed } from "@/lib/billing/builderV1DraftCheckout";
import {assertBuilderFreeCheckoutRecovery,readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {matchesFreeCheckoutReservation,type BuilderFreeCheckoutOffer} from "@/lib/billing/v1FreeCheckoutUiPolicy";
import {projectLiveCheckoutOffers,retireVerifiedBuilderCheckout} from "@/lib/billing/builderPendingCheckout";
import { readReviewedBuilderCatalog } from "@zoeskoul/platform-server/billing/platformBuilderPaidPeriod";
import Stripe from "stripe";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { resolvePlatformBillingCatalog } from "@zoeskoul/platform-server/billing/productCatalog";
import { projectBuilderBillingPlan } from "@zoeskoul/platform-server/billing/platformBuilderPlans";
import { createPlatformBillingPortalSession,createRestrictedPlatformPortalSession,requireRestrictedLivePortalConfiguration } from "@zoeskoul/platform-server/billing/platformPortalLifecycle";
import { activePlatformProductSubscription } from "@zoeskoul/platform-server/billing/subscriptionProjection";
import type { PlatformStripeCustomerDeps } from "@zoeskoul/platform-server/billing/platformStripeCustomer";
import { resolveZoeBuildOrigins } from "@/lib/appOrigins";
import { requirePlatformPriceForProduct } from "@zoeskoul/platform-server/billing/productCatalog";
import { BILLING_CHECKOUT_SESSION_LIFETIME_MS } from "@zoeskoul/platform-server/billing/platformCheckoutReservation";
import { createProductCheckoutAdapter } from "@zoeskoul/platform-server/billing/platformProductCheckout";
import { prepareReservedPlatformCheckout } from "@zoeskoul/platform-server/billing/platformReservedCheckoutGate";
import { createOrRecoverPlatformSubscriptionCheckout, findPlatformCheckoutAttemptSession, expirePlatformCheckoutSession } from "@zoeskoul/platform-server/billing/platformCheckoutLifecycle";
import { withValidPlatformStripeCustomer } from "@zoeskoul/platform-server/billing/platformStripeCustomer";
import { collectPlatformSubscriptionPages } from "@zoeskoul/platform-server/billing/platformSubscriptionLifecycle";
import { hasCurrentSubscriptionAccess } from "@zoeskoul/platform-server/billing/subscriptionEligibility";
import { blocksNewPlatformCheckout } from "@zoeskoul/platform-server/billing/platformStripeSubscriptionState";
import {projectStripeNextInvoice} from "@zoeskoul/platform-server/billing/platformNextInvoice";
import {registeredBuilderStripeProducts,stripePriceProductId,requireVerifiedBuilderStripePrice} from "@zoeskoul/platform-server/billing/platformStripeProductIdentity";
import { verifiedPlatformSubscriptionRows } from "@zoeskoul/platform-server/billing/platformSubscriptionOwnership";
import { classifyBuilderCheckoutSession } from "@/lib/billing/platformBillingFlowEvidence";
import {selectedLiveBuilderRevision,assertLiveBuilderCatalog} from "@/lib/billing/productionBuilderCheckoutPolicy";
import {resolveBuilderLiveCatalogRevision} from "@zoeskoul/platform-server/billing/platformBuilderLiveCatalog";
import {createHash} from "node:crypto";
import {builderImmediateCancellationBinding,dispatchBuilderImmediateCancellation} from "@/lib/billing/builderImmediateCancellation";
import {readLiveCheckoutPresentation} from "@/lib/billing/liveCheckoutPresentation";
import {readBuilderCapabilityRevision} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";

let client: Stripe | null = null;
/** Same platform Stripe account/key as Zoéskoul. NEVER a merchant's Stripe key. */
function platformStripe(): Stripe {
  assertBuilderStripeEnvironment(process.env);
  const secret = process.env.LEARNOIR_STRIPE_SECRET_KEY?.trim();
  if (!secret || !secret.startsWith("sk_")) throw new Error("Platform Stripe key unavailable.");
  client ??= new Stripe(secret);
  return client;
}

// Shared provider, product-scoped checkout authority. No separate customer
// is created for an existing verified platform account.
const builderCheckout=createProductCheckoutAdapter({client:prisma,product:"builder_ai",stripe:{
  account:()=>platformStripe().accounts.retrieve(),
  sessions:customer=>collectPlatformSubscriptionPages({listPage:cursor=>platformStripe().checkout.sessions.list({
    customer,limit:100,expand:["data.line_items"],...(cursor?{starting_after:cursor}:{})})}),
}});
export const readBuilderProductCheckout=builderCheckout.read;

export async function listBuilderPlatformPlans() {
  await assertBuilderStagingBillingDatabase(prisma,process.env);
  const catalog = resolvePlatformBillingCatalog(process.env);
  const prices = catalog.filter(item => item.product === "builder_ai");
  if (!prices.length) return {configured:false, plans: []};
  const stripe = platformStripe();
  const plans = await Promise.all(prices.map(async item => {
    const price = await stripe.prices.retrieve(item.priceId);
    requireVerifiedBuilderStripePrice({catalog,priceId:price.id,
      stripeProductId:stripePriceProductId(price.product),
      builderProductIds:registeredBuilderStripeProducts(process.env)});
    return projectBuilderBillingPlan(catalog, price);
  }));
  return {configured:true, plans};
}

/** Live, read-only Stripe lifecycle for this verified customer. The canonical
 * Web webhook owns local subscription projection and grants. */
export async function readBuilderStripeLifecycle(customerId:string):Promise<Readonly<{
  subscriptionId:string;status:string;periodEnd:string|null;priceId?:string;immediateCancellationBinding?:string|null;
  cancelAt:string|null;cancelAtPeriodEnd:boolean;
  nextBillingDate:string|null;nextBillingAmountMinor:number|null;nextBillingCurrency:string|null;
}>|null>{
  await assertBuilderStagingBillingDatabase(prisma,process.env);
  if(!/^cus_[A-Za-z0-9_]+$/.test(customerId))throw Error("UNVERIFIED_STRIPE_CUSTOMER");
  const catalog=resolvePlatformBillingCatalog(process.env);
  const products=registeredBuilderStripeProducts(process.env);
  if(!products.size)return null;
  const stripe=platformStripe();
  const subscriptions=await collectPlatformSubscriptionPages({listPage:async cursor=>
    stripe.subscriptions.list({customer:customerId,status:"all",limit:100,
      expand:["data.items.data.price"],...(cursor?{starting_after:cursor}:{})})});
  const eligible=subscriptions.filter(sub=>{
    const subCustomer=typeof sub.customer==="string"?sub.customer:sub.customer.id;
    if(subCustomer!==customerId || sub.livemode!==(process.env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_live_")??false) ||
      sub.metadata?.billingProduct!=="builder_ai")return false;
    // Platform Builder plans are one recurring Stripe price, not mixed product carts.
    if(sub.items.data.length!==1)return false;
    const verified=sub.items.data.some(item=>{
      const priceId=item.price?.id;
      if(!priceId)return false;
      try{requireVerifiedBuilderStripePrice({catalog,priceId,
        stripeProductId:stripePriceProductId(item.price.product),builderProductIds:products});return true;}
      catch{return false;}
    });
    if(!verified)return false;
    const end=sub.items.data.map(item=>item.current_period_end).filter((v):v is number=>typeof v==="number")
      .sort((a,b)=>b-a)[0]??null;
    return hasCurrentSubscriptionAccess({status:sub.status,
      trialEnd:sub.trial_end?new Date(sub.trial_end*1000):null,
      currentPeriodEnd:end?new Date(end*1000):null});
  });
  // Detect multiple valid subscriptions but never combine their evidence.
  if(eligible.length>1)throw Error("MULTIPLE_ACTIVE_BUILDER_SUBSCRIPTIONS");
  const current=eligible[0];
  if(!current)return null;
  const periodEnd=current.items.data.map(item=>item.current_period_end).filter((v):v is number=>typeof v==="number")
    .sort((a,b)=>b-a)[0]??null;
  const cancelAt=typeof current.cancel_at==="number"?current.cancel_at:null;
  const noFutureInvoice=current.cancel_at_period_end || current.status==="canceled";
  let nextBillingDate:string|null=null,nextBillingAmountMinor:number|null=null,nextBillingCurrency:string|null=null;
  if(!noFutureInvoice){
    // Stripe's upcoming invoice preview, not a locally calculated plan price.
    try{
      const invoice=await stripe.invoices.createPreview({customer:customerId,subscription:current.id});
      const projected=projectStripeNextInvoice(invoice,Date.now(),noFutureInvoice);
      if(!cancelAt || !projected.nextBillingDate ||
        new Date(projected.nextBillingDate).getTime()<cancelAt*1000){
        nextBillingDate=projected.nextBillingDate;
        nextBillingAmountMinor=projected.nextBillingAmountMinor;
        nextBillingCurrency=projected.nextBillingCurrency;
      }
    }catch{ // No upcoming invoice / Stripe temporarily unavailable: never invent a date or amount.
    }
  }
  return {subscriptionId:current.id,status:current.status,priceId:current.items.data[0]!.price.id,
    immediateCancellationBinding:builderImmediateCancellationBinding(current,current.metadata?.userId??"",customerId,current.livemode),
    periodEnd:periodEnd?new Date(periodEnd*1000).toISOString():null,
    cancelAt:cancelAt?new Date(cancelAt*1000).toISOString():null,
    cancelAtPeriodEnd:current.cancel_at_period_end,
    nextBillingDate,nextBillingAmountMinor,nextBillingCurrency};
}

/** A read-only review of a change to the same subscription. The
 * current paid period and target catalog are independently verified. */
export async function readBuilderV1PlanChangeReview(userId:string,target:PlanChangeTarget) {
  const {review,expectation,downgrade}=await inspectBuilderV1PlanChange(userId,target);
  if(review.direction==="downgrade"&&downgrade&&builderDowngradeConfirmationAllowed(userId,process.env)){
    try{await verifyDowngradeEligibility(userId,downgrade);return projectV1DowngradeConfirmation(review,true,true);}catch{return review;}
  }
  return projectV1UpgradeConfirmation(review,Boolean(expectation),builderUpgradeConfirmationAllowed(userId,process.env));
}

type DowngradeContext={sub:Stripe.Subscription;currentPriceId:string;targetPriceId:string;customerId:string;revisionId:string;targetAmountMinor:number};
async function inspectBuilderV1PlanChange(userId:string,target:PlanChangeTarget,quotedAt?:number,readSchedule=false):Promise<{review:PlanChangeReview;expectation:BuilderUpgradeExpectation|null;downgrade?:DowngradeContext;scheduled?:ScheduleStatus;targetRevisionId?:string}> {
  await assertBuilderStagingBillingDatabase(prisma,process.env);
  const staging=isBuilderStagingBilling(process.env);
  const bootstrap=builderPlanChangeRevision(userId,process.env);
  if(!bootstrap) throw Error("BUILDER_PLAN_CHANGE_UNAVAILABLE");
  const live=process.env.NODE_ENV==="production"&&!staging;
  const strictReview=live||staging;
  const liveCatalog=live?await readLiveBuilderCheckoutCatalog():null;
  const selectedRevision=liveCatalog?.revisionId??bootstrap;
  const now=new Date();
  const [access,user]=await Promise.all([
    readBuilderPaidAccess({client:prisma,userId,now}),
    prisma.user.findUnique({where:{id:userId},select:{stripeCustomerId:true}}),
  ]);
  if(!access || !user?.stripeCustomerId || (!live&&access.revisionId!==selectedRevision))
    throw Error("BUILDER_PLAN_CHANGE_CURRENT_UNVERIFIED");
  const [remote,revision]=await Promise.all([
    readBuilderStripeLifecycle(user.stripeCustomerId),
    prisma.platformBuilderCatalogRevision.findUnique({where:{id:access.revisionId}}),
  ]);
  if(!remote || !revision || remote.status!=="active" || remote.periodEnd!==access.periodEnd.toISOString() ||
      (!readSchedule&&(remote.cancelAtPeriodEnd || remote.cancelAt))) throw Error("BUILDER_PLAN_CHANGE_CURRENT_UNVERIFIED");
  const originalPlans=readReviewedBuilderCatalog(revision);
  const current=originalPlans.find(p=>p.key===access.packageKey);
  if(!current)throw Error("BUILDER_PLAN_CHANGE_CURRENT_UNVERIFIED");
  const stripe=platformStripe();
  const [sub,owner]=await Promise.all([
    stripe.subscriptions.retrieve(remote.subscriptionId),
    prisma.subscription.findUnique({where:{stripeSubscriptionId:remote.subscriptionId},select:{userId:true,stripeCustomerId:true,priceId:true,billingProduct:true,status:true,currentPeriodEnd:true}}),
  ]);
  const item=sub.items.data[0];
  if(!owner || owner.userId!==userId || owner.stripeCustomerId!==user.stripeCustomerId || owner.priceId!==current.priceId ||
      owner.billingProduct!=="builder_ai" || owner.status!=="active" || owner.currentPeriodEnd?.getTime()!==access.periodEnd.getTime() ||
      sub.id!==remote.subscriptionId || sub.livemode!==live || sub.status!=="active" || (typeof sub.customer==="string"?sub.customer:sub.customer.id)!==user.stripeCustomerId ||
      sub.metadata.userId!==userId || sub.metadata.billingProduct!=="builder_ai" || sub.items.has_more!==false || sub.items.data.length!==1 ||
      !item || item.price.id!==current.priceId || item.price.livemode!==live || item.quantity!==1 || item.current_period_end*1000!==access.periodEnd.getTime() ||
      (!readSchedule&&(sub.schedule || sub.pending_update || sub.cancel_at_period_end || sub.cancel_at)) || sub.pause_collection)
    throw Error("BUILDER_PLAN_CHANGE_CURRENT_UNVERIFIED");
  const catalog=resolvePlatformBillingCatalog(process.env);
  const products=registeredBuilderStripeProducts(process.env);
  const plans=liveCatalog?[current,...liveCatalog.plans.filter(p=>p.key!==current.key)]:originalPlans;
  const next=plans.find(p=>p.key===target);
  if(target!=="free"&&!next)throw Error("BUILDER_PLAN_CHANGE_INVALID");
  // Reuse the existing bound draft authorization; never trust a browser price.
  const verifyPlan=async (plan:NonNullable<typeof current>,expectedRevision:string,requireActive=false)=>{
    const [price,binding]=await Promise.all([
      stripe.prices.retrieve(plan.priceId),
      prisma.platformBuilderCatalogPriceBinding.findUnique({where:{priceId:plan.priceId}}),
    ]);
    requireVerifiedBuilderStripePrice({catalog,priceId:price.id,stripeProductId:stripePriceProductId(price.product),builderProductIds:products});
    if(!binding || binding.revisionId!==expectedRevision || binding.packageKey!==plan.key)throw Error("BUILDER_PLAN_CHANGE_BINDING_REQUIRED");
    if(live){
      // An inactive historical price may still fund an existing subscription.
      // It must never be sold as a new target; the active target catalog has
      // already independently verified all three active prices.
      if(price.id!==plan.priceId||(requireActive&&!price.active)||!price.livemode||price.currency!==plan.currency||price.unit_amount!==plan.unitAmountMinor||price.type!=="recurring"||price.billing_scheme!=="per_unit"||price.recurring?.interval!=="month"||price.recurring.interval_count!==1||price.recurring.usage_type!=="licensed"||price.lookup_key?.startsWith("zoebuild_v1_test_draft_")||price.metadata?.zoebuild_release==="v1-test-draft")throw Error("BUILDER_PLAN_CHANGE_BINDING_REQUIRED");
    }else{
      projectBuilderBillingPlan(catalog,price);
      if(staging&&requireActive&&!price.active)throw Error("BUILDER_PLAN_CHANGE_BINDING_REQUIRED");
      authorizeBuilderV1TestCheckout({userId,price,binding,plan,env:process.env,stagingDatabaseVerified:staging});
    }
  };
  await verifyPlan(current,revision.id);
  if(next&&next.key!==current.key)await verifyPlan(next,selectedRevision,true);
  const projected=projectV1PlanChangeReview({current,target,plans,periodEnd:access.periodEnd,now:new Date()});
  const review={...projected,...(strictReview&&next?{reviewBinding:createHash("sha256").update(JSON.stringify([userId,sub.id,item.id,revision.id,selectedRevision,current.priceId,next.priceId,access.periodEnd.toISOString()])).digest("hex")}: {})};
  if(readSchedule){
    if(target!=="free")throw Error("BUILDER_PLAN_CHANGE_STATUS_INVALID");
    const cancellation=projectVerifiedPeriodEndCancellation({current:current.key,periodEnd:item.current_period_end,remote,subscription:sub});
    if(cancellation)return {review,expectation:null,scheduled:cancellation};
    if(sub.pending_update){
      if(sub.schedule!==null)throw Error("BUILDER_UPGRADE_RECOVERY_UNVERIFIED");
      const original=await prisma.platformBuilderPeriodPayment.findUnique({where:{subscriptionId_periodStart:{subscriptionId:sub.id,periodStart:new Date(item.current_period_start*1000)}},include:{lot:true,upgradeCommand:true,upgrade:true,downgradeCommand:true}});
      if(!original?.upgradeCommand||original.upgrade||original.downgradeCommand||original.lot.userId!==userId||original.customerId!==user.stripeCustomerId||original.priceId!==current.priceId||original.periodEnd.getTime()!==access.periodEnd.getTime())throw Error("BUILDER_UPGRADE_RECOVERY_UNVERIFIED");
      const binding=await prisma.platformBuilderCatalogPriceBinding.findUnique({where:{priceId:original.upgradeCommand.targetPriceId}});
      if(!binding||(!live&&binding.revisionId!==selectedRevision))throw Error("BUILDER_UPGRADE_RECOVERY_UNVERIFIED");
      const expected=await readBuilderUpgradeCommand({client:prisma,userId,subscriptionId:sub.id,periodEnd:access.periodEnd,revisionId:binding.revisionId});
      if(expected.originalInvoiceId!==original.invoiceId||expected.current.priceId!==current.priceId||expected.customerId!==user.stripeCustomerId||expected.itemId!==item.id||expected.target.key!==binding.packageKey)throw Error("BUILDER_UPGRADE_RECOVERY_UNVERIFIED");
      await verifyPlan(expected.target,binding.revisionId);
      const invoiceId=typeof sub.latest_invoice==="string"?sub.latest_invoice:sub.latest_invoice?.id;
      if(!invoiceId)throw Error("BUILDER_UPGRADE_RECOVERY_UNVERIFIED");
      const recovery=await verifyBuilderPendingUpgradeRecovery({invoiceId,expected,subscription:sub,secretKey:process.env.LEARNOIR_STRIPE_SECRET_KEY,catalog,builderProductIds:products,reader:{retrieveInvoice:id=>stripe.invoices.retrieve(id),listInvoiceLines:id=>stripe.invoices.listLineItems(id,{limit:3})}});
      return {review,expectation:null,scheduled:recovery};
    }
  }
  if(sub.schedule){
    // Only the status reader may inspect an existing schedule. All mutation
    // and quote paths continue to refuse any attached schedule.
    if(!readSchedule||target!=="free")throw Error("BUILDER_DOWNGRADE_SCHEDULE_INVALID");
    const scheduleId=typeof sub.schedule==="string"?sub.schedule:sub.schedule.id;
    const schedule=await stripe.subscriptionSchedules.retrieve(scheduleId);
    // A prior reserved schedule stays bound to its original target revision,
    // not whichever new catalog is now advertised.
    const scheduledRevisionId=schedule.metadata?.revisionId;
    if(!scheduledRevisionId||! /^[a-f0-9]{64}$/.test(scheduledRevisionId)||(!live&&scheduledRevisionId!==selectedRevision))throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
    const scheduledRevision=await prisma.platformBuilderCatalogRevision.findUnique({where:{id:scheduledRevisionId}});
    const scheduledTarget=scheduledRevision&&readReviewedBuilderCatalog(scheduledRevision).find(p=>p.priceId===schedule.metadata?.targetPriceId);
    if(!scheduledTarget||!paidDowngradeTarget(current.key,scheduledTarget.key))throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
    await verifyPlan(scheduledTarget,scheduledRevisionId);
    const expected=downgradeExpectation(userId,{sub,currentPriceId:current.priceId,targetPriceId:scheduledTarget.priceId,customerId:user.stripeCustomerId,revisionId:scheduledRevisionId,targetAmountMinor:scheduledTarget.unitAmountMinor});
    const original=await readBuilderDowngradePeriod(prisma,expected);
    if(!matchesBuilderDowngradeCommand(original,expected))throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
    assertScheduledDowngrade(schedule,{...expected,livemode:live});
    const preview=await stripe.invoices.createPreview({schedule:scheduleId});
    const line=preview.lines.data[0];
    if(preview.livemode!==live||preview.currency!==scheduledTarget.currency||preview.amount_due!==scheduledTarget.unitAmountMinor||preview.total!==scheduledTarget.unitAmountMinor||preview.lines.has_more||preview.lines.data.length!==1||line?.pricing?.price_details?.price!==scheduledTarget.priceId||line.period.start!==item.current_period_end||line.parent?.subscription_item_details?.proration!==false)throw Error("BUILDER_DOWNGRADE_RENEWAL_PREVIEW_UNVERIFIED");
    return {review,expectation:null,scheduled:{kind:"scheduled",current:current.key,target:scheduledTarget.key,effectiveAt:review.currentPeriodEnd,nextAmountMinor:preview.amount_due,currency:scheduledTarget.currency}};
  }
  // A reserved command with no complete remote schedule is an unknown outcome,
  // never a green light for a new mutation or a misleading "no schedule".
  if(readSchedule){
    const original=await prisma.platformBuilderPeriodPayment.findUnique({where:{subscriptionId_periodStart:{subscriptionId:sub.id,periodStart:new Date(item.current_period_start*1000)}},select:{downgradeCommand:{select:{originalInvoiceId:true}},upgradeCommand:{select:{originalInvoiceId:true}},upgrade:{select:{originalInvoiceId:true}}}});
    if(original?.downgradeCommand)throw Error("BUILDER_DOWNGRADE_CHECK_STATUS_NO_RETRY");
    if(original?.upgradeCommand&&!original.upgrade)throw Error("BUILDER_UPGRADE_CHECK_STATUS_NO_RETRY");
  }
  if(review.direction!=="upgrade"||!next)return {review,expectation:null,...(next?{downgrade:{sub,currentPriceId:current.priceId,targetPriceId:next.priceId,customerId:user.stripeCustomerId,revisionId:selectedRevision,targetAmountMinor:next.unitAmountMinor}}:{})};
  // Preview only: no subscription update, charge, or ledger mutation.
  const currentSecond=Math.floor(Date.now()/1000),prorationDate=quotedAt??currentSecond;
  if(!Number.isSafeInteger(prorationDate)||prorationDate>currentSecond||currentSecond-prorationDate>300||prorationDate<item.current_period_start||prorationDate>=item.current_period_end)return {review:{...review,upgradeProration:null},expectation:null};
  try {
    const invoice=await stripe.invoices.createPreview({customer:user.stripeCustomerId,subscription:sub.id,
      subscription_details:{items:[{id:item.id,price:next.priceId,quantity:1}],
        proration_behavior:"always_invoice",proration_date:prorationDate}});
    const upgradeProration=projectV1UpgradeProration(invoice,{customerId:user.stripeCustomerId,subscriptionId:sub.id,
      itemId:item.id,currentPriceId:current.priceId,targetPriceId:next.priceId,currency:review.currency,
      prorationDate,periodEnd:item.current_period_end,targetMonthlyAmountMinor:next.unitAmountMinor,livemode:live});
    const result={...review,upgradeProration};
    if(!upgradeProration)return {review:result,expectation:null};
    const original=await prisma.platformBuilderPeriodPayment.findUnique({where:{subscriptionId_periodStart:{subscriptionId:sub.id,periodStart:new Date(item.current_period_start*1000)}},include:{lot:true,upgradeCommand:true,upgrade:true,downgradeCommand:true}});
    const latestInvoice=typeof sub.latest_invoice==="string"?sub.latest_invoice:sub.latest_invoice?.id;
    const productId=stripePriceProductId(item.price.product);
    // A simple, still-current, paid original invoice must be the exact invoice
    // credited by Stripe. Otherwise the strict settlement verifier would fail.
    const oldLine=invoice.lines.data.find(line=>line.pricing?.price_details?.price===current.priceId&&line.parent?.subscription_item_details?.proration===true);
    const newLine=invoice.lines.data.find(line=>line.pricing?.price_details?.price===next.priceId&&line.parent?.subscription_item_details?.proration===true);
    if(!original||!productId||!oldLine||!newLine||original.upgradeCommand||original.upgrade||original.downgradeCommand||original.lot.userId!==userId||original.priceId!==current.priceId||original.customerId!==user.stripeCustomerId||original.invoiceId!==latestInvoice||original.periodEnd.getTime()!==item.current_period_end*1000||oldLine.parent?.subscription_item_details?.proration_details?.credited_items?.invoice!==original.invoiceId||oldLine.pricing?.price_details?.product!==productId||newLine.pricing?.price_details?.product!==productId||sub.collection_method!=="charge_automatically")return {review:result,expectation:null};
    return {review:result,targetRevisionId:selectedRevision,expectation:{userId,customerId:user.stripeCustomerId,subscriptionId:sub.id,itemId:item.id,originalInvoiceId:original.invoiceId,productId,current,target:next,periodStart:item.current_period_start,periodEnd:item.current_period_end,prorationDate,expectedAmountMinor:upgradeProration.amountMinor}};
  } catch {return {review:{...review,upgradeProration:null},expectation:null};}
}

/** Controlled acceptance only. Does not expose an upgrade mutation to the UI. */
export async function readBuilderV1TestUpgradeQuote(userId:string,target:PlanChangeTarget){
  if(!localPlanChangeAcceptanceAllowed(userId,process.env))throw Error("BUILDER_UPGRADE_CONFIRM_UNAVAILABLE");
  const {review,expectation}=await inspectBuilderV1PlanChange(userId,target);
  if(!expectation||!review.upgradeProration)throw Error("BUILDER_UPGRADE_EXECUTABLE_QUOTE_UNAVAILABLE");
  return {current:review.current,target:review.target,currency:review.currency,...review.upgradeProration} as const;
}

/** The authenticated owner explicitly approves the exact server-quoted amount and
 * timestamp. Reserve before the single Stripe update. No automatic retry and
 * no local payment/entitlement writes here: the Web webhook owns settlement. */
export async function confirmBuilderV1Upgrade(input:{userId:string;target:PlanChangeTarget;amountMinor:number;asOf:string;expectedCurrent?:PlanChangeTarget;reviewBinding?:string}){
  if(!builderUpgradeConfirmationAllowed(input.userId,process.env))throw Error("BUILDER_UPGRADE_CONFIRM_UNAVAILABLE");
  const live=process.env.NODE_ENV==="production"&&!isBuilderStagingBilling(process.env);
  const strictReview=process.env.NODE_ENV==="production";
  const quotedAt=Date.parse(input.asOf)/1000;
  if(!Number.isSafeInteger(quotedAt)||!Number.isSafeInteger(input.amountMinor)||input.amountMinor<=0)throw Error("BUILDER_UPGRADE_QUOTE_INVALID");
  const {expectation:e,review,targetRevisionId:revisionId}=await inspectBuilderV1PlanChange(input.userId,input.target,quotedAt);
  if(!e||!revisionId||(strictReview&&(!input.reviewBinding||input.reviewBinding!==review.reviewBinding))||e.expectedAmountMinor!==input.amountMinor||(input.expectedCurrent!==undefined&&e.current.key!==input.expectedCurrent))throw Error("BUILDER_UPGRADE_QUOTE_CHANGED");
  const {idempotencyKey}=await reserveBuilderUpgradeCommand({client:prisma,expected:e,revisionId});
  // Never use a payment behavior that would apply unpaid changes.
  const updated=await platformStripe().subscriptions.update(e.subscriptionId,{items:[{id:e.itemId,price:e.target.priceId,quantity:1}],proration_behavior:"always_invoice",proration_date:e.prorationDate,payment_behavior:"pending_if_incomplete"},{idempotencyKey});
  const invoiceId=typeof updated.latest_invoice==="string"?updated.latest_invoice:updated.latest_invoice?.id;
  if(updated.id!==e.subscriptionId||updated.livemode!==live||!invoiceId||invoiceId===e.originalInvoiceId)throw Error("BUILDER_UPGRADE_DISPATCH_OUTCOME_UNKNOWN");
  return {kind:updated.pending_update?"pending_payment":"awaiting_webhook",target:e.target.key} as const;
}

/** Read the provider-owned schedule, never infer it from a next invoice alone. */
export async function readBuilderV1ScheduleStatus(userId:string):Promise<ScheduleStatus>{
 const {scheduled}=await inspectBuilderV1PlanChange(userId,"free",undefined,true);
 return scheduled??{kind:"none"};
}

function downgradeExpectation(userId:string,d:DowngradeContext):BuilderDowngradeExpectation{
 const {sub}=d,item=sub.items.data[0]!;
 const latest=typeof sub.latest_invoice==="string"?sub.latest_invoice:sub.latest_invoice?.id;
 if(!latest)throw Error("BUILDER_DOWNGRADE_PAYMENT_NOT_SETTLED");
 return {userId,subscriptionId:sub.id,customerId:d.customerId,itemId:item.id,currentPriceId:d.currentPriceId,targetPriceId:d.targetPriceId,revisionId:d.revisionId,periodStart:item.current_period_start,periodEnd:item.current_period_end,latestInvoiceId:latest,targetAmountMinor:d.targetAmountMinor};
}
async function verifyDowngradeEligibility(userId:string,d:DowngradeContext){
 assertSimpleDowngradeSubscription(d.sub);
 const expected=downgradeExpectation(userId,d);
 if(expected.periodEnd-Math.floor(Date.now()/1000)<3600||new Date(expected.periodEnd*1000).getUTCDate()>28)throw Error("BUILDER_DOWNGRADE_BOUNDARY_UNSUPPORTED");
 const original=await readBuilderDowngradePeriod(prisma,expected);
 if(original.downgradeCommand)throw Error("BUILDER_DOWNGRADE_PERIOD_ALREADY_RESERVED");
 return expected;
}
/** Reserve the exact reviewed period before any Stripe change. The same
 * transaction fence excludes a concurrent upgrade, even across replicas. */
export async function scheduleBuilderV1Downgrade(input:{userId:string;target:PlanChangeTarget;expectedCurrent:PlanChangeTarget;expectedPeriodEnd:string;expectedMonthlyMinor:number;reviewBinding?:string}){
 if(!builderDowngradeConfirmationAllowed(input.userId,process.env))throw Error("BUILDER_DOWNGRADE_UNAVAILABLE");
 const live=process.env.NODE_ENV==="production"&&!isBuilderStagingBilling(process.env);
 const strictReview=process.env.NODE_ENV==="production";
 const {review,downgrade:d}=await inspectBuilderV1PlanChange(input.userId,input.target);
 if(!d||(strictReview&&(!input.reviewBinding||input.reviewBinding!==review.reviewBinding))||review.direction!=="downgrade"||review.target==="free"||review.current!==input.expectedCurrent||review.currentPeriodEnd!==input.expectedPeriodEnd||review.targetMonthlyAmountMinor!==input.expectedMonthlyMinor)throw Error("BUILDER_DOWNGRADE_REVIEW_CHANGED");
 const expected=await verifyDowngradeEligibility(input.userId,d),e={...expected,livemode:live};
 const stripe=platformStripe();
 const before=await stripe.subscriptions.retrieve(e.subscriptionId);
 assertSimpleDowngradeSubscription(before);
 const matchesCurrent=(s:Stripe.Subscription)=>s.id===e.subscriptionId&&s.livemode===live&&s.status==="active"&&(typeof s.customer==="string"?s.customer:s.customer.id)===e.customerId&&s.metadata.userId===e.userId&&s.metadata.billingProduct==="builder_ai"&&!s.pending_update&&!s.cancel_at&&!s.cancel_at_period_end&&!s.pause_collection&&s.items.has_more===false&&s.items.data.length===1&&s.items.data[0]?.id===e.itemId&&s.items.data[0]?.price.id===e.currentPriceId&&s.items.data[0]?.price.livemode===live&&s.items.data[0]?.quantity===1&&s.items.data[0]?.current_period_start===e.periodStart&&s.items.data[0]?.current_period_end===e.periodEnd&&(typeof s.latest_invoice==="string"?s.latest_invoice:s.latest_invoice?.id)===e.latestInvoiceId;
 if(!matchesCurrent(before)||before.schedule)throw Error("BUILDER_DOWNGRADE_CURRENT_CHANGED");
 const {idempotencyKey:key}=await reserveBuilderDowngradeCommand({client:prisma,expected});
 // Never automatically replay after a reserved command. Inspect the exact
 // provider schedule on subsequent reads; an incomplete attach stays fenced.
 const attached=await stripe.subscriptionSchedules.create({from_subscription:e.subscriptionId},{idempotencyKey:key+":attach"});
 const update=buildDowngradeScheduleUpdate(attached,e,Math.floor(Date.now()/1000));
 const scheduled=await stripe.subscriptionSchedules.update(attached.id,update,{idempotencyKey:key+":schedule"});
 if(scheduled.id!==attached.id)throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
 assertScheduledDowngrade(scheduled,e);
 const after=await stripe.subscriptions.retrieve(e.subscriptionId);
 if(!matchesCurrent(after)||after.schedule!==scheduled.id)throw Error("BUILDER_DOWNGRADE_CURRENT_NOT_PRESERVED_NO_RETRY");
 const access=await readBuilderPaidAccess({client:prisma,userId:input.userId});
 if(access?.packageKey!==review.current||access.periodEnd.toISOString()!==review.currentPeriodEnd)throw Error("BUILDER_DOWNGRADE_ACCESS_NOT_PRESERVED_NO_RETRY");
 const preview=await stripe.invoices.createPreview({schedule:scheduled.id});
 const line=preview.lines.data[0];
 if(preview.livemode!==live||preview.currency!==review.currency||preview.amount_due!==review.targetMonthlyAmountMinor||preview.total!==review.targetMonthlyAmountMinor||preview.lines.has_more||preview.lines.data.length!==1||line?.pricing?.price_details?.price!==e.targetPriceId||line.period.start!==e.periodEnd||line.parent?.subscription_item_details?.proration!==false)throw Error("BUILDER_DOWNGRADE_RENEWAL_PREVIEW_UNVERIFIED_NO_RETRY");
 return {kind:"scheduled",scheduleId:scheduled.id,current:review.current,target:review.target,effectiveAt:review.currentPeriodEnd,nextAmountMinor:preview.amount_due} as const;
}

const customerDeps: PlatformStripeCustomerDeps = {
  findUser: (userId) => prisma.user.findUnique({
    where:{id:userId}, select:{email:true,stripeCustomerId:true},
  }),
  compareAndSetCustomerId: async (userId,expected,customerId) => (await prisma.user.updateMany({
    where:{id:userId,stripeCustomerId:expected},data:{stripeCustomerId:customerId},
  })).count===1,
  retrieveCustomer: (customerId) => platformStripe().customers.retrieve(customerId),
  createCustomer: (userId,email,idempotencyKey) => platformStripe().customers.create({
    metadata:{userId}, email:email??undefined,
  },{idempotencyKey}),
};

/** Explicit customer-authorized termination of the exact reviewed Builder subscription.
 * This path does not alter the shared Stripe portal or any local credit balance. */
export async function cancelBuilderSubscriptionImmediately(userId:string,expectedBinding:string){
  const user=await prisma.user.findUnique({where:{id:userId},select:{stripeCustomerId:true}});
  const customerId=user?.stripeCustomerId;
  const key=process.env.LEARNOIR_STRIPE_SECRET_KEY?.trim()??"";
  if(!customerId||!/^sk_(live|test)_[A-Za-z0-9_]+$/.test(key))throw Error("BUILDER_CANCEL_REVIEW_STALE");
  const live=key.startsWith("sk_live_");
  const current=await readBuilderStripeLifecycle(customerId);
  if(!current||current.immediateCancellationBinding!==expectedBinding)throw Error("BUILDER_CANCEL_REVIEW_STALE");
  const local=await prisma.subscription.findFirst({where:{userId,stripeSubscriptionId:current.subscriptionId,
    stripeCustomerId:customerId,billingProduct:"builder_ai",priceId:current.priceId??""},select:{status:true,currentPeriodEnd:true,trialEnd:true}});
  if(!local||!hasCurrentSubscriptionAccess(local))throw Error("BUILDER_CANCEL_REVIEW_STALE");
  const stripe=platformStripe();
  const sub=await stripe.subscriptions.retrieve(current.subscriptionId,{expand:["items.data.price"]});
  if(sub.id!==current.subscriptionId||sub.items.data[0]?.price.id!==current.priceId)throw Error("BUILDER_CANCEL_REVIEW_STALE");
  return dispatchBuilderImmediateCancellation({userId,customerId,live,expectedBinding,subscription:sub,
    assertVerifiedPrice:price=>requireVerifiedBuilderStripePrice({catalog:resolvePlatformBillingCatalog(process.env),
      priceId:price.id,stripeProductId:stripePriceProductId(price.product),builderProductIds:registeredBuilderStripeProducts(process.env)}),
    hasOutstandingBilling:async()=>{
      const [open,draft,pending,period]=await Promise.all([
        stripe.invoices.list({customer:customerId,status:"open",limit:1}),
        stripe.invoices.list({customer:customerId,status:"draft",limit:1}),
        stripe.invoiceItems.list({customer:customerId,pending:true,limit:1}),
        prisma.platformBuilderPeriodPayment.findUnique({where:{subscriptionId_periodStart:{subscriptionId:sub.id,
          periodStart:new Date(sub.items.data[0]!.current_period_start*1000)}},select:{upgradeCommand:{select:{originalInvoiceId:true}},upgrade:{select:{originalInvoiceId:true}},downgradeCommand:{select:{originalInvoiceId:true}}}}),
      ]);
      return [open,draft,pending].some(page=>page.has_more||page.data.length>0)||Boolean(period?.downgradeCommand||(period?.upgradeCommand&&!period.upgrade));
    },
    retrieveCurrent:id=>stripe.subscriptions.retrieve(id,{expand:["items.data.price"]}),
    cancel:(id,params)=>stripe.subscriptions.cancel(id,params),
  });
}

/** Refuse portal access without a verified Builder subscription and customer binding. */
export async function createBuilderPlatformBillingPortal(userId:string,locale:string) {
  const catalog = resolvePlatformBillingCatalog(process.env);
  const priceIds = catalog.filter(p=>p.product === "builder_ai").map(p=>p.priceId);
  if (!priceIds.length) throw new Error("BUILDER_BILLING_CATALOG_UNAVAILABLE");
  const [user, rows] = await Promise.all([
    prisma.user.findUnique({where:{id:userId},select:{stripeCustomerId:true}}),
    prisma.subscription.findMany({where:{userId,priceId:{in:priceIds}},select:{
      stripeCustomerId:true,priceId:true,billingProduct:true,status:true,currentPeriodEnd:true,trialEnd:true,cancelAtPeriodEnd:true,
    }}),
  ]);
  const owned = verifiedPlatformSubscriptionRows({storedStripeCustomerId:user?.stripeCustomerId,rows});
  const active = activePlatformProductSubscription({product:"builder_ai",catalog,subscriptions:owned.filter(row=>row.billingProduct==="builder_ai")});
  const remote= user?.stripeCustomerId?await readBuilderStripeLifecycle(user.stripeCustomerId):null;
  if (!active || !remote) {
    throw new Error("BUILDER_BILLING_SUBSCRIPTION_REQUIRED");
  }
  const origin = resolveZoeBuildOrigins().zoebuildOrigin;
  const returnUrl = new URL(`/${locale}/billing`,origin).href;
  return createPlatformBillingPortalSession({
    userId,returnUrl,customerDeps,
    createSession: (customerId, url) => createRestrictedPlatformPortalSession({
      customerId,returnUrl:url,secretKey:process.env.LEARNOIR_STRIPE_SECRET_KEY,
      configurationId:process.env.ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID,
      retrieveConfiguration:id=>platformStripe().billingPortal.configurations.retrieve(id),
      createSession:params=>platformStripe().billingPortal.sessions.create(params),
    }),
  });
}


/** Read-only publication admission shared by the plans endpoint and Checkout.
 * The selected revision is explicit, never the latest draft. No price creation,
 * grant, provider model dispatch, or subscription mutation occurs here. */
async function readLiveBuilderCatalog() {
  const bootstrap=selectedLiveBuilderRevision(process.env);
  if(!bootstrap)throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  const systemId=process.env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID;
  const login=expectedDatabaseLogin(process.env);
  const rows=await prisma.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='zoeskoul' AND current_schema()='public' AND inet_server_port()=5432 AND current_user::text=${login} AND session_user=current_user AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${systemId} FROM pg_control_system()) AS ok`;
  if(rows.length!==1||rows[0]?.ok!==true)throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  const revisionId=await resolveBuilderLiveCatalogRevision(prisma,bootstrap);
  if(!revisionId)throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  await requireRestrictedLivePortalConfiguration({configurationId:process.env.ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID,
    retrieveConfiguration:id=>platformStripe().billingPortal.configurations.retrieve(id)});
  const [revision,bindings,capabilityPolicy]=await Promise.all([
    prisma.platformBuilderCatalogRevision.findUnique({where:{id:revisionId}}),
    prisma.platformBuilderCatalogPriceBinding.findMany({where:{revisionId},select:{priceId:true,revisionId:true,packageKey:true}}),
    readBuilderCapabilityRevision(prisma),
  ]);
  if(!revision||revision.id!==revisionId)throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  const plans=readReviewedBuilderCatalog(revision);
  const catalog=resolvePlatformBillingCatalog(process.env),stripe=platformStripe();
  const products=registeredBuilderStripeProducts(process.env);
  const prices=await Promise.all(plans.map(async plan=>{
    const price=await stripe.prices.retrieve(plan.priceId);
    if(price.id!==plan.priceId)throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
    requireVerifiedBuilderStripePrice({catalog,priceId:price.id,stripeProductId:stripePriceProductId(price.product),builderProductIds:products});
    projectBuilderBillingPlan(catalog,price);
    return price;
  }));
  assertLiveBuilderCatalog({revisionId,plans,bindings,prices});
  return {revisionId,catalog,stripe,plans,bindings,capabilityPolicy};
}

/** Subscription mutations require the verified live catalog and account checks. */
async function readLiveBuilderCheckoutCatalog() {
  return readLiveBuilderCatalog();
}

/** The same price, product, and bound authorization used for real checkout. */
async function verifyBuilderCheckoutPrice(userId:string,priceId:string) {
  await assertBuilderStagingBillingDatabase(prisma,process.env);
  const staging=isBuilderStagingBilling(process.env);
  if(process.env.NODE_ENV==="production"&&!staging){
    if(!userId.trim())throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
    const live=await readLiveBuilderCheckoutCatalog();
    const binding=live.bindings.find(b=>b.priceId===priceId);
    const reviewed=live.plans.find(p=>p.priceId===priceId);
    if(!binding||!reviewed)throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
    return {catalog:live.catalog,stripe:live.stripe,binding,reviewed};
  }
  const catalog=resolvePlatformBillingCatalog(process.env);
  requirePlatformPriceForProduct({catalog,product:"builder_ai",priceId});
  const stripe=platformStripe();
  // Server-side confirmation prevents retired/non-recurring prices from being charged.
  const providerPrice=await stripe.prices.retrieve(priceId);
  requireVerifiedBuilderStripePrice({catalog,priceId,
    stripeProductId:stripePriceProductId(providerPrice.product),
    builderProductIds:registeredBuilderStripeProducts(process.env)});
  projectBuilderBillingPlan(catalog,providerPrice);
  // Look up bindings even if Stripe draft metadata has been removed. No Stripe
  // checkout reservation/customer writes can happen until this gate passes.
  const binding=await prisma.platformBuilderCatalogPriceBinding.findUnique({where:{priceId},include:{revision:true}});
  const reviewed=binding ? readReviewedBuilderCatalog(binding.revision).find(p=>p.priceId===priceId&&p.key===binding.packageKey)??null : null;
  authorizeBuilderV1TestCheckout({userId,price:providerPrice,binding,plan:reviewed,env:process.env,stagingDatabaseVerified:staging});
  return {catalog,stripe,binding,reviewed};
}

/** Reuse the existing account eligibility and exact pending-session evidence
 * for both test and live plan presentation. */
async function readBuilderCheckoutOfferState(userId:string,livemode:boolean){
  const owner=await builderCheckout.read(userId);
  if(!owner?.email?.trim()||Boolean(owner.billingCheckoutAttemptId)!==Boolean(owner.billingCheckoutReservedAt))return null;
  let selectedPrice:string|null=null;
  let action:"choose"|"resume"|"replace"="choose";
  let pending:{attemptId:string;customerId:string;sessionId:string}|null=null;
  if(owner.billingCheckoutAttemptId){
    if(!owner.stripeCustomerId)return null;
    // The same ledger eligibility handles former paid accounts. This exact
    // reservation bypass is read-only; provider session proof follows below.
    await assertBuilderFreeCheckoutRecovery({client:prisma,userId,attemptId:owner.billingCheckoutAttemptId});
    const customerId=owner.stripeCustomerId;
    const sessions=await collectPlatformSubscriptionPages({listPage:cursor=>platformStripe().checkout.sessions.list({customer:customerId,limit:100,expand:["data.line_items"],...(cursor?{starting_after:cursor}:{})})});
    const matching=sessions.filter(s=>s.metadata?.checkoutAttemptId===owner.billingCheckoutAttemptId);
    if(matching.length!==1)return null;
    const session=matching[0];
    if(!matchesFreeCheckoutReservation(session,{userId,customerId,attemptId:owner.billingCheckoutAttemptId},livemode))return null;
    selectedPrice=session.metadata?.priceId??null;
    if(!selectedPrice)return null;
    action=session.status==="open"?"resume":"replace";
    pending={attemptId:owner.billingCheckoutAttemptId,customerId,sessionId:session.id};
  }else{
    // Canonical Free eligibility, including existing funding and storage checks.
    await readBuilderFreeMonth({client:prisma,userId});
  }
  return {action,selectedPrice,pending};
}

/** Read-only test-mode options. A pending reservation is not Free eligibility:
 * only its independently verified, unpaid Builder session can be resumed/replaced.
 * Actual checkout always rechecks authorization and the atomic reservation gate. */
export async function readBuilderV1FreeCheckoutOffers(userId:string,revisionId:string,plans:ReturnType<typeof readReviewedBuilderCatalog>):Promise<BuilderFreeCheckoutOffer[]> {
  const staging=isBuilderStagingBilling(process.env);
  await assertBuilderStagingBillingDatabase(prisma,process.env);
  if(!(staging?Boolean(userId.trim())&&isBuilderStagingBillingConfigured(process.env):builderV1FreeCheckoutAcceptanceAllowed(userId)) ||
    process.env.ZOEBUILD_V1_TEST_CHECKOUT!=="1" ||
    process.env.ZOEBUILD_V1_TEST_FULFILLMENT!=="1" || !process.env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_") ||
    revisionId!==process.env.ZOEBUILD_V1_TEST_REVISION_ID || !/^[a-f0-9]{64}$/.test(revisionId))return [];
  if(!staging){
    const [identity]=await prisma.$queryRaw<Array<{db:string;schema:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
    if(identity?.db!=="learnoir_db"||identity.schema!=="public"||identity.port!==55432||identity.replica)return [];
  }
  const state=await readBuilderCheckoutOfferState(userId,false);
  if(!state)return [];
  const {action,selectedPrice}=state;
  const offers=await Promise.all(plans.filter(p=>!selectedPrice||p.priceId===selectedPrice).map(async plan=>{
    try{
      const {binding,reviewed}=await verifyBuilderCheckoutPrice(userId,plan.priceId);
      if(binding?.revisionId!==revisionId||binding.packageKey!==plan.key||reviewed?.key!==plan.key)return null;
      return {key:plan.key,priceId:plan.priceId,action} satisfies BuilderFreeCheckoutOffer;
    }catch{return null;}
  }));
  return offers.filter((offer):offer is NonNullable<typeof offer>=>offer!==null);
}

/** Production plan presentation is derived from the same verified catalog as
 * the write path. An unavailable account simply has no selectable offer. */
export async function readBuilderLiveBillingPlans(userId:string,canChoose:boolean){
  const live=await readLiveBuilderCatalog();
  const {checkoutAvailability,freeCheckoutOffers}=await readLiveCheckoutPresentation<BuilderFreeCheckoutOffer>(
    async()=>{
      const state=canChoose?await readBuilderCheckoutOfferState(userId,true):null;
      return state?projectLiveCheckoutOffers(live.plans,state):[];
    });
  return {configured:true,checkoutAvailability,plans:live.plans.map(({priceId,label,currency,unitAmountMinor,interval,intervalCount})=>({priceId,label,currency,unitAmountMinor,interval,intervalCount})),
    capabilityPolicy:live.capabilityPolicy,checkoutMode:"live" as const,freeCheckoutOffers,packagePreviewStatus:"READY",
    packagePreview:live.plans.map(({key,monthlyCredits,nativeStorageBytes,currency,unitAmountMinor,features})=>({key,monthlyCredits,nativeStorageBytes,currency,unitAmountMinor,features:[...features],state:"published" as const}))};
}

/** Only the authenticated owner's exact unpaid Builder reservation can be cancelled. */
export async function cancelBuilderPendingCheckout(input:Readonly<{userId:string;checkoutAttemptId:string}>):Promise<boolean>{
  if(process.env.NODE_ENV!=="production"||!process.env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_live_"))return false;
  const state=await readBuilderCheckoutOfferState(input.userId,true);
  if(!state?.pending||!state.selectedPrice||state.pending.attemptId!==input.checkoutAttemptId)return false;
  const stripe=platformStripe();
  const retrieve=(id:string)=>stripe.checkout.sessions.retrieve(id,{expand:["line_items"]});
  return retireVerifiedBuilderCheckout({
    owner:{userId:input.userId,customerId:state.pending.customerId,attemptId:state.pending.attemptId},
    sessionId:state.pending.sessionId,priceId:state.selectedPrice,retrieve,
    expire:id=>expirePlatformCheckoutSession({sessionId:id,expire:s=>stripe.checkout.sessions.expire(s),retrieve}),
    release:(u,a)=>builderCheckout.release(u,a),
  });
}

export type BuilderCheckoutResult = Readonly<{
  kind:"created"|"resumed"|"already_subscribed"|"conflict"|"completed"|"stale"|"missing_user";
  url?:string;
}>;

/** App-specific catalog/URL/Stripe adapter. Canonical attempt, customer, and
 * provider-state lifecycles live in platform-server. No merchant Stripe here. */
export async function startBuilderPlatformCheckout(input: Readonly<{
  userId:string; priceId:string; checkoutAttemptId:string; locale:string; replacePendingAttemptId?:string;
}>): Promise<BuilderCheckoutResult> {
  const {userId,priceId,checkoutAttemptId,locale}=input;
  const {catalog,stripe}=await verifyBuilderCheckoutPrice(userId,priceId);
  const staging=isBuilderStagingBilling(process.env);
  const live=process.env.NODE_ENV==="production"&&!staging;
  const strict=live||staging;
  if(input.replacePendingAttemptId){
    if(!live||input.replacePendingAttemptId===checkoutAttemptId)return {kind:"conflict"};
    // The replacement price was verified above. Expire and retire only the
    // exact old session before entering the existing atomic checkout gate.
    if(!await cancelBuilderPendingCheckout({userId,checkoutAttemptId:input.replacePendingAttemptId}))return {kind:"conflict"};
  }
  if(strict){
    const owner=await builderCheckout.read(userId);
    if(!owner?.email?.trim()||Boolean(owner.billingCheckoutAttemptId)!==Boolean(owner.billingCheckoutReservedAt))throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
    if(!owner.billingCheckoutAttemptId)await readBuilderFreeMonth({client:prisma,userId});
    else if(owner.billingCheckoutAttemptId!==checkoutAttemptId){
      const state=await readBuilderCheckoutOfferState(userId,live);
      if(!state||state.selectedPrice!==priceId)throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
    }
  }
  const reserve=(u:string,a:string)=>builderCheckout.reserve(u,a);
  const release=(u:string,a:string)=>builderCheckout.release(u,a);
  const findSession=async(u:string,a:string)=>{
    const bound=await prisma.user.findUnique({where:{id:u},select:{stripeCustomerId:true}});
    if(!bound?.stripeCustomerId)return null;
    const pages=await collectPlatformSubscriptionPages({
      listPage:async(cursor)=>{
        const page=await stripe.checkout.sessions.list({customer:bound.stripeCustomerId!,limit:100,
          expand:["data.line_items"],...(cursor?{starting_after:cursor}:{})});
        return page;
      },
    });
    if(strict){
      const matching=pages.filter(session=>session.metadata?.checkoutAttemptId===a);
      if(matching.length>1)throw Error("BUILDER_CHECKOUT_ATTEMPT_AMBIGUOUS");
      const session=matching[0];
      if(!session)return null;
      if(session.status==="complete")return session; // never retry a completed attempt
      if(!matchesFreeCheckoutReservation(session,{userId:u,customerId:bound.stripeCustomerId,attemptId:a},live))return null;
      return session;
    }
    return findPlatformCheckoutAttemptSession({sessions:pages,checkoutAttemptId:a,
      statuses:["open","complete","expired"]});
  };
  const prepared=await prepareReservedPlatformCheckout({
    userId,attemptId:checkoutAttemptId,priceId,useTrial:false,reserve,release,findSession,
  });
  if(prepared.kind==="resume")return {kind:"resumed",url:verifiedCheckoutUrl(prepared.url)};
  if(prepared.kind!=="ready")return {kind:prepared.kind};
  const origin=resolveZoeBuildOrigins().zoebuildOrigin;
  const billingPath=`/${locale}/billing`;
  const successUrl=new URL(billingPath,origin);
  successUrl.searchParams.set("checkout","success");
  // Stripe requires the literal token, not the percent-encoded URLSearchParams form.
  const successHref=`${successUrl.href}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl=new URL(billingPath,origin);
  cancelUrl.searchParams.set("checkout","cancelled");
  const expireAt=Math.floor((prepared.reservedAt.getTime()+BILLING_CHECKOUT_SESSION_LIFETIME_MS)/1000);
  let deterministicCheckoutRejection=false;
  try {
    const out=await withValidPlatformStripeCustomer({userId,deps:customerDeps,operate:async(customerId)=>{
      await builderCheckout.confirmIdentity(userId,customerId);
      // Stripe is authoritative. Local webhook lag must not create duplicate paid plans.
      const subscriptions=await collectPlatformSubscriptionPages({
        listPage:async(cursor)=>stripe.subscriptions.list({customer:customerId,status:"all",limit:100,
          expand:["data.items.data.price"],...(cursor?{starting_after:cursor}:{})}),
      });
      const builderPrices=new Set(catalog.filter(p=>p.product==="builder_ai").map(p=>p.priceId));
      const builderProducts=registeredBuilderStripeProducts(process.env);
      const existing=subscriptions.some(sub=>{
        // Price AND independent Stripe product ID determine duplicate billing,
        // regardless of missing/edited subscription metadata.
        const matchingItem=sub.items.data.some(item=>builderPrices.has(item.price.id)&&
          Boolean(stripePriceProductId(item.price.product)&&builderProducts.has(stripePriceProductId(item.price.product)!)));
        if(strict){
          // An old or malformed Builder subscription cannot become a duplicate
          // charge merely because its retired price is absent from today's catalog.
          if(sub.items.has_more!==false)throw Error("BUILDER_SUBSCRIPTION_EVIDENCE_INCOMPLETE");
          const builder=sub.metadata?.billingProduct==="builder_ai"||sub.items.data.some(item=>builderPrices.has(item.price.id)||builderProducts.has(stripePriceProductId(item.price.product)??""));
          return builder&&blocksNewPlatformCheckout(sub.status);
        }
        if(!matchingItem)return false;
        // Stripe terminal cancellation is authoritative: old period_end is NOT a duplicate.
        // Scheduled cancellation is still active in Stripe and prevents a second charge.
        return blocksNewPlatformCheckout(sub.status);
      });
      if(existing)return {kind:"already_subscribed" as const};
      const sessions=strict?await collectPlatformSubscriptionPages({listPage:cursor=>stripe.checkout.sessions.list({customer:customerId,limit:100,expand:["data.line_items"],...(cursor?{starting_after:cursor}:{})})}):
        (await stripe.checkout.sessions.list({customer:customerId,limit:100,expand:["data.line_items"]})).data;
      if(strict){
        const matching=sessions.filter(session=>session.metadata?.checkoutAttemptId===checkoutAttemptId);
        if(matching.length>1)throw Error("BUILDER_CHECKOUT_ATTEMPT_AMBIGUOUS");
        const session=matching[0];
        if(session?.status==="complete")return {kind:"completed" as const};
        if(session&&(!matchesFreeCheckoutReservation(session,{userId,customerId,attemptId:checkoutAttemptId},live)||session.status!=="open"||session.metadata?.priceId!==priceId))throw Error("BUILDER_CHECKOUT_ATTEMPT_INVALID");
      }
      if(findPlatformCheckoutAttemptSession({sessions,checkoutAttemptId,statuses:["complete"]}))return {kind:"completed" as const};
      const checkout=await createOrRecoverPlatformSubscriptionCheckout({
        checkoutAttemptId,priceId,useTrial:false,successUrl:successHref,
        listSessions:async()=>sessions,
        createSession:async()=>{try{
          if(strict)await verifyBuilderCheckoutPrice(userId,priceId);
          return await stripe.checkout.sessions.create({
          mode:"subscription",customer:customerId,
          line_items:[{price:priceId,quantity:1}],
          client_reference_id:userId,
          success_url:successHref,cancel_url:cancelUrl.href,
          expires_at:expireAt,
          metadata:{userId,priceId,checkoutAttemptId,useTrial:"false",billingProduct:"builder_ai"},
          subscription_data:{metadata:{userId,priceId,checkoutAttemptId,billingProduct:"builder_ai"}},
        },{idempotencyKey:`platform-builder-checkout:${checkoutAttemptId}`});
        }catch(err){const e=(err&&typeof err==="object")?err as {type?:unknown;rawType?:unknown}:null;
        if(e?.type==="StripeInvalidRequestError"||e?.rawType==="invalid_request_error")deterministicCheckoutRejection=true;throw err;}},
      });
      return {kind:"created" as const,url:verifiedCheckoutUrl(checkout.url)};
    }});
    if(out.kind==="already_subscribed")await release(userId,checkoutAttemptId);
    return out;
  }catch(error){
    // Release only when Stripe conclusively rejects the POST before creation.
    if(deterministicCheckoutRejection){
      await release(userId,checkoutAttemptId).catch(()=>false);
    }
    throw error;
  }
}

function verifiedCheckoutUrl(raw:string|null):string{
  if(!raw)throw new Error("Stripe Checkout URL unavailable");
  const url=new URL(raw);
  if(url.protocol!=="https:"||url.hostname!=="checkout.stripe.com"||url.username||url.password){
    throw new Error("Untrusted Stripe Checkout URL");
  }
  return url.href;
}

/** Read-only session verification. A success URL is never payment evidence. */
export async function verifyBuilderPlatformCheckoutReturn(input: Readonly<{
  sessionId:string;
  userId:string;
  customerId:string;
  subscriptionIds:readonly string[];
}>): Promise<Readonly<{state:"verified" | "paid_unreconciled" | "pending" | "invalid";subscriptionId:string|null}>> {
  await assertBuilderStagingBillingDatabase(prisma,process.env);
  if (!/^cs_(?:test|live)_[A-Za-z0-9_]{4,190}$/.test(input.sessionId)) return {state:"invalid",subscriptionId:null};
  const checkout = await platformStripe().checkout.sessions.retrieve(input.sessionId);
  const customerId = typeof checkout.customer === "string" ? checkout.customer : checkout.customer?.id ?? null;
  const subscriptionId = typeof checkout.subscription === "string" ? checkout.subscription : checkout.subscription?.id ?? null;
  const catalog = resolvePlatformBillingCatalog(process.env);
  const state=classifyBuilderCheckoutSession({
    session:{mode:checkout.mode,status:checkout.status,paymentStatus:checkout.payment_status,
      livemode:checkout.livemode,userId:checkout.client_reference_id,
      billingProduct:checkout.metadata?.billingProduct ?? null,priceId:checkout.metadata?.priceId ?? null,
      customerId,subscriptionId},
    userId:input.userId,customerId:input.customerId,subscriptionIds:input.subscriptionIds,
    builderPriceIds:catalog.filter(p=>p.product==="builder_ai").map(p=>p.priceId),
    expectedLivemode:process.env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_live_") ?? false,
  });
  return {state,subscriptionId:state==="verified"||state==="paid_unreconciled"?subscriptionId:null};
}

/** Reconstruct payment evidence after the Checkout return URL has been lost.
 * Stripe is the authority. Search only the exact currently eligible Builder
 * subscription; never infer payment from DB rows, grants, or a webhook alone.
 * A missing/ambiguous/unpaid session does not verify payment.
 */
export async function recoverVerifiedBuilderCheckoutForSubscription(input:Readonly<{
  userId:string;customerId:string;subscriptionId:string;subscriptionIds:readonly string[];
}>):Promise<boolean>{
  await assertBuilderStagingBillingDatabase(prisma,process.env);
  if(!/^sub_[A-Za-z0-9_]+$/.test(input.subscriptionId) ||
    !/^cus_[A-Za-z0-9_]+$/.test(input.customerId) ||
    !input.subscriptionIds.includes(input.subscriptionId))return false;
  const stripe=platformStripe();
  const page=await stripe.checkout.sessions.list({subscription:input.subscriptionId,limit:100});
  // Never mark payment verified when relevant results might be omitted.
  if(page.has_more)return false;
  const catalog=resolvePlatformBillingCatalog(process.env);
  const builderPriceIds=catalog.filter(p=>p.product==="builder_ai").map(p=>p.priceId);
  const expectedLivemode=process.env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_live_")??false;
  let verifiedCount=0;
  for(const checkout of page.data){
    const customerId=typeof checkout.customer==="string"?checkout.customer:checkout.customer?.id??null;
    const subscriptionId=typeof checkout.subscription==="string"?checkout.subscription:checkout.subscription?.id??null;
    if(subscriptionId!==input.subscriptionId)continue;
    const state=classifyBuilderCheckoutSession({
      session:{mode:checkout.mode,status:checkout.status,paymentStatus:checkout.payment_status,
        livemode:checkout.livemode,userId:checkout.client_reference_id,
        billingProduct:checkout.metadata?.billingProduct??null,priceId:checkout.metadata?.priceId??null,
        customerId,subscriptionId},
      userId:input.userId,customerId:input.customerId,subscriptionIds:input.subscriptionIds,
      builderPriceIds,expectedLivemode,
    });
    if(state==="verified")verifiedCount++;
    if(verifiedCount>1)return false;
  }
  return verifiedCount===1;
}
