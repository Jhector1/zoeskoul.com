import "server-only";
import type Stripe from "stripe";
import {checkPlatformStripeEventEnvironment} from "@zoeskoul/platform-server/billing/platformStripeEventEnvironment";
import {isBuilderV1LocalTestDatabase,isBuilderStagingBilling,isBuilderStagingBillingConfigured,verifyBuilderStagingBillingDatabase} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
import { prisma } from "@/lib/prisma";
import {verifyBuilderLivePlatformDatabase} from "@/lib/billing/builderPlatformDatabaseIdentity";
import { getStripe } from "@/lib/stripe";
import { resolvePlatformBillingCatalog } from "@zoeskoul/platform-server/billing/productCatalog";
import { registeredBuilderStripeProducts, stripePriceProductId, verifiedStripePlatformProduct } from "@zoeskoul/platform-server/billing/platformStripeProductIdentity";
import { verifyBuilderInvoiceEvidence, verifyBuilderUpgradeInvoiceEvidence, type BuilderInvoiceProof, type BuilderInvoiceProviderReader } from "@zoeskoul/platform-server/billing/platformBuilderInvoiceEvidence";
import { fulfillVerifiedBuilderMonthlyCredits } from "@zoeskoul/platform-server/billing/platformBuilderPaidPeriod";

import {readBuilderUpgradeCommand} from "@zoeskoul/platform-server/billing/platformBuilderUpgradeCommand";
import {fulfillVerifiedBuilderUpgrade} from "@zoeskoul/platform-server/billing/platformBuilderUpgradeSettlement";

type Input = Readonly<{ invoiceId: string; subscription: Stripe.Subscription; ownerSaved: boolean; livemode: boolean; upgradeOnly?:true }>;
type Env = Readonly<Record<string, string | undefined>>;
type Deps = Readonly<{
  verifyStagingDatabase?():Promise<boolean>;
  isBound(priceId: string, revisionId: string | null, subscriptionId: string, userId: string): Promise<boolean|string>;
  reconcileUpgrade?(input: Input, userId: string, revisionId: string): Promise<boolean>;
  verify(invoiceId: string): Promise<BuilderInvoiceProof>;
  fulfill(proof: BuilderInvoiceProof): Promise<{kind: "fulfilled" | "expired"}>;
}>;

/** Canonical paid-invoice bridge. Test checkout retains its exact test
 * revision fence; live monthly fulfillment follows the immutable price binding
 * of the actual paid subscription, even after a newer catalog is published.
 * Live upgrades require the existing immutable server-owned upgrade command. */
export async function reconcileV1PaidInvoice(input: Input, env: Env, deps: Deps): Promise<boolean> {
  const {subscription: sub} = input;
  const items = sub.items?.data ?? [];
  const marked = items.some(({price}) => price?.lookup_key?.startsWith("zoebuild_v1_test_draft_") || price?.metadata?.zoebuild_release === "v1-test-draft");
  const live = input.livemode === true || sub.livemode === true;
  const staging=isBuilderStagingBilling(env);
  if(staging&&(live||!isBuilderStagingBillingConfigured(env)))throw Error("BUILDER_V1_TEST_ENVIRONMENT_REQUIRED");
  if (!live && (env.ZOEBUILD_V1_TEST_FULFILLMENT !== "1" || !marked)) return false;
  const catalog=resolvePlatformBillingCatalog(env);
  const builderProducts=registeredBuilderStripeProducts(env);
  if (live) {
    // Only Builder invoices enter this path. Other platform products keep their
    // existing reconciliation. A malformed Builder invoice must fail, not be
    // recorded as successfully processed without granting its paid allowance.
    const builder = marked || sub.metadata?.billingProduct === "builder_ai" ||
      items.some(({price}) => catalog.some(p=>p.product==="builder_ai" && p.priceId===price?.id) ||
        builderProducts.has(stripePriceProductId(price?.product)??""));
    if (!builder) return false;
    if (marked || env.NODE_ENV!=="production" || input.livemode!==true || sub.livemode!==true ||
      checkPlatformStripeEventEnvironment({secretKey:env.LEARNOIR_STRIPE_SECRET_KEY,event:{livemode:true}})!=="accepted")
      throw Error("BUILDER_V1_LIVE_ENVIRONMENT_REQUIRED");
  } else if (!(staging?isBuilderStagingBillingConfigured(env):env.NODE_ENV==="development"&&isBuilderV1LocalTestDatabase(env)) || !env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_") ||
      input.livemode !== false || sub.livemode !== false) throw Error("BUILDER_V1_TEST_ENVIRONMENT_REQUIRED");
  const ownerId=sub.metadata?.userId;
  const revisionId=live ? null : env.ZOEBUILD_V1_TEST_REVISION_ID;
  if (!ownerId?.trim() || (!live && (!revisionId || !/^[a-f0-9]{64}$/.test(revisionId))))
    throw Error(live ? "BUILDER_V1_LIVE_ACCOUNT_REQUIRED" : "BUILDER_V1_TEST_ACCOUNT_REQUIRED");
  const price = items[0]?.price;
  if (!input.ownerSaved || sub.status !== "active" || items.length !== 1 || sub.items.has_more !== false || !price || price.livemode !== live ||
      verifiedStripePlatformProduct({priceId:price.id, stripeProductId:stripePriceProductId(price.product),
        subscriptionProductHint:sub.metadata?.billingProduct, catalog, builderProductIds:builderProducts}) !== "builder_ai")
    throw Error(live ? "BUILDER_V1_LIVE_SUBSCRIPTION_INVALID" : "BUILDER_V1_TEST_SUBSCRIPTION_INVALID");
  if(staging&&!await deps.verifyStagingDatabase?.())throw Error("BUILDER_STAGING_DATABASE_IDENTITY_REQUIRED");
  const bound=await deps.isBound(price.id,revisionId??null,sub.id,ownerId);
  if (!bound || (live&&(typeof bound!=="string"||!/^[a-f0-9]{64}$/.test(bound)))) throw Error("BUILDER_PRICE_NOT_BOUND");
  const boundRevision=live?bound as string:revisionId;
  if (boundRevision && await deps.reconcileUpgrade?.(input,ownerId,boundRevision)) return true;
  if(live&&input.upgradeOnly)throw Error("BUILDER_UPGRADE_COMMAND_REQUIRED");
  if (input.upgradeOnly) return false;
  // The verifier rejects subscription_update and any non-simple paid monthly
  // invoice. The existing ledger independently rechecks ownership, catalog,
  // risk, payment identity and grants credit plus storage in one transaction.
  const proof = await deps.verify(input.invoiceId);
  if (proof.evidence.invoiceId !== input.invoiceId || proof.evidence.subscriptionId !== sub.id || proof.evidence.priceId !== price.id ||
      proof.evidence.customerId !== (typeof sub.customer === "string" ? sub.customer : sub.customer.id)) throw Error("BUILDER_V1_INVOICE_REFERENCE_MISMATCH");
  return (await deps.fulfill(proof)).kind === "fulfilled";
}

export function reconcileV1PaidInvoiceFromStripe(input: Input) {
  return reconcileV1PaidInvoice(input, process.env, {
    verifyStagingDatabase:()=>verifyBuilderStagingBillingDatabase(prisma,process.env),
    isBound: async (priceId,revisionId,subscriptionId,userId) => {
      if(revisionId===null){
        // Live invoice fulfillment must target the same verified platform DB17
        // cluster as the production worker, never a copied local database.
        if(!await verifyBuilderLivePlatformDatabase(prisma))throw Error("BUILDER_V1_LIVE_DATABASE_IDENTITY_REQUIRED");
      }
      const [binding,owner]=await Promise.all([
        prisma.platformBuilderCatalogPriceBinding.findUnique({where:{priceId},select:{revisionId:true}}),
        prisma.subscription.findUnique({where:{stripeSubscriptionId:subscriptionId},select:{userId:true,priceId:true,billingProduct:true}}),
      ]);
      if(!binding||!/^[a-f0-9]{64}$/.test(binding.revisionId)||(revisionId!==null&&binding.revisionId!==revisionId)||owner?.userId!==userId||owner.priceId!==priceId||owner.billingProduct!=="builder_ai")return false;
      return revisionId===null?binding.revisionId:true;
    },
    reconcileUpgrade: async (input,userId,revisionId) => {
      const invoice=await getStripe().invoices.retrieve(input.invoiceId);
      if(invoice.billing_reason!=="subscription_update") return false;
      const item=input.subscription.items.data[0];
      if(!item || !Number.isSafeInteger(item.current_period_end))throw Error("BUILDER_UPGRADE_COMMAND_REQUIRED");
      const expected=await readBuilderUpgradeCommand({client:prisma,subscriptionId:input.subscription.id,
        periodEnd:new Date(item.current_period_end*1000),userId,revisionId});
      if(expected.target.priceId!==item.price.id || expected.itemId!==item.id)throw Error("BUILDER_UPGRADE_COMMAND_MISMATCH");
      const proof=await verifyBuilderUpgradeInvoiceEvidence({invoiceId:input.invoiceId,expected,...invoiceReader(3)});
      await fulfillVerifiedBuilderUpgrade({client:prisma,proof,expected});
      return true;
    },
    verify: invoiceId => verifyBuilderInvoiceEvidence({invoiceId,...invoiceReader()}),
    fulfill: proof => fulfillVerifiedBuilderMonthlyCredits({client:prisma, proof}),
  });
}

function invoiceReader(lineLimit:2|3=2): {secretKey:string|undefined;catalog:ReturnType<typeof resolvePlatformBillingCatalog>;builderProductIds:ReturnType<typeof registeredBuilderStripeProducts>;reader:BuilderInvoiceProviderReader} {
  return {secretKey:process.env.LEARNOIR_STRIPE_SECRET_KEY,
    catalog:resolvePlatformBillingCatalog(process.env),builderProductIds:registeredBuilderStripeProducts(process.env),reader:{
      retrieveInvoice:id=>getStripe().invoices.retrieve(id),
      listInvoiceLines:id=>getStripe().invoices.listLineItems(id,{limit:lineLimit}),
      listInvoicePayments:id=>getStripe().invoicePayments.list({invoice:id,limit:2}),
      retrieveSubscription:id=>getStripe().subscriptions.retrieve(id),
      retrievePaymentIntent:id=>getStripe().paymentIntents.retrieve(id,{expand:["latest_charge"]}),
    }};
}
