import "server-only";
import { getStripe } from "@/lib/stripe";
import { resolvePlatformBillingCatalog } from "@zoeskoul/platform-server/billing/productCatalog";
import { registeredBuilderStripeProducts } from "@zoeskoul/platform-server/billing/platformStripeProductIdentity";
import { verifyBuilderInvoiceEvidence } from "@zoeskoul/platform-server/billing/platformBuilderInvoiceEvidence";

/** Read-only server adapter. Not yet called by webhook/checkout: refund and
 * dispute reconciliation must first own these payment identities durably. */
export function verifyBuilderPaidInvoice(invoiceId: string) {
  const stripe = getStripe();
  return verifyBuilderInvoiceEvidence({
    invoiceId,
    secretKey: process.env.LEARNOIR_STRIPE_SECRET_KEY,
    catalog: resolvePlatformBillingCatalog(process.env),
    builderProductIds: registeredBuilderStripeProducts(process.env),
    reader: {
      retrieveInvoice: id => stripe.invoices.retrieve(id),
      listInvoiceLines: id => stripe.invoices.listLineItems(id,{limit:2}),
      listInvoicePayments: id => stripe.invoicePayments.list({invoice:id,limit:2}),
      retrieveSubscription: id => stripe.subscriptions.retrieve(id),
      retrievePaymentIntent: id => stripe.paymentIntents.retrieve(id,{expand:["latest_charge"]}),
    },
  });
}
