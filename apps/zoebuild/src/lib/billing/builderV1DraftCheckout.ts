import {isBuilderV1LocalTestDatabase,isBuilderStagingBilling,isBuilderStagingBillingConfigured} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";

/** Environment guard for the destructive Stripe test-checkout acceptance
 * harness. This is not Free chat or product eligibility. */
export function builderV1FreeCheckoutAcceptanceAllowed(userId:string,env:Readonly<Record<string,string|undefined>>=process.env):boolean {
  return Boolean(userId.trim())&&env.NODE_ENV==="development"&&isBuilderV1LocalTestDatabase(env)&&
    Boolean(env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_"));
}

/** Server-side stop for newly provisioned test-mode draft prices, not an
 * entitlement or publication authority. Existing price ownership checks stay
 * in force. Remove this stop only with the verified fulfillment release. */
export function assertBuilderV1DraftCheckoutBlocked(price: Readonly<{
  lookup_key?: string | null;
  metadata?: Readonly<Record<string, string>> | null;
}>): void {
  if (price.lookup_key?.startsWith("zoebuild_v1_test_draft_") ||
      price.metadata?.zoebuild_release === "v1-test-draft") {
    throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  }
}

/** The draft stop remains the default. A bound price cannot become a saleable
 * production price simply because Stripe metadata was removed. The local pilot
 * permits authenticated accounts and one approved test revision. */
export function authorizeBuilderV1TestCheckout(input: Readonly<{
  userId: string;
  price: Readonly<{id:string; livemode:boolean; lookup_key?:string|null; metadata?:Readonly<Record<string,string>>|null;
    currency:string; unit_amount:number|null; recurring:Readonly<{interval:string;interval_count:number}>|null}>;
  binding: Readonly<{priceId:string; revisionId:string; packageKey:string}> | null;
  plan: Readonly<{priceId:string; key:string; currency:string; unitAmountMinor:number; interval:string; intervalCount:number}> | null;
  env: Readonly<Record<string,string|undefined>>;
  stagingDatabaseVerified?: boolean;
}>): void {
  const {userId,price,binding,plan,env}=input;
  const staging=isBuilderStagingBilling(env);
  const testDatabase=staging?isBuilderStagingBillingConfigured(env)&&input.stagingDatabaseVerified===true:
    env.NODE_ENV==="development"&&isBuilderV1LocalTestDatabase(env);
  const marked=Boolean(price.lookup_key?.startsWith("zoebuild_v1_test_draft_") || price.metadata?.zoebuild_release === "v1-test-draft");
  // No unbound or unmarked live Builder sale may bypass the V1 release stop.
  // The verified monthly invoice bridge is not checkout publication authority.
  if (!staging && !marked && !binding && env.NODE_ENV!=="production" && price.livemode===false) return;
  const deny=(checks: Record<string, boolean>)=>{
    if (env.NODE_ENV === "development") {
      console.warn("[v1-checkout-denied]", JSON.stringify(checks));
    }
    throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  };
  if (!marked || env.ZOEBUILD_V1_TEST_CHECKOUT!=="1" || env.ZOEBUILD_V1_TEST_FULFILLMENT!=="1" ||
      !testDatabase || !env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_") || price.livemode!==false ||
      !userId.trim() || !/^[a-f0-9]{64}$/.test(env.ZOEBUILD_V1_TEST_REVISION_ID??"") ||
      !binding || binding.revisionId!==env.ZOEBUILD_V1_TEST_REVISION_ID || binding.priceId!==price.id || !plan ||
      plan.priceId!==price.id || plan.key!==binding.packageKey || plan.currency!==price.currency ||
      plan.unitAmountMinor!==price.unit_amount || plan.interval!=="month" || plan.intervalCount!==1 ||
      price.recurring?.interval!=="month" || price.recurring.interval_count!==1) return deny({
    draftMarker:marked,
    checkoutEnabled:env.ZOEBUILD_V1_TEST_CHECKOUT==="1",
    fulfillmentEnabled:env.ZOEBUILD_V1_TEST_FULFILLMENT==="1",
    development:env.NODE_ENV==="development",
    testKey:Boolean(env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_")),
    testPrice:price.livemode===false,
    testDatabase,
    authenticatedUserPresent:Boolean(userId.trim()),
    revisionConfigured:/^[a-f0-9]{64}$/.test(env.ZOEBUILD_V1_TEST_REVISION_ID??""),
    bindingPresent:Boolean(binding),
    bindingRevisionMatches:Boolean(binding && binding.revisionId===env.ZOEBUILD_V1_TEST_REVISION_ID),
    bindingPriceMatches:Boolean(binding && binding.priceId===price.id),
    reviewedPlanPresent:Boolean(plan),
    reviewedPriceMatches:Boolean(plan && plan.priceId===price.id && plan.key===binding?.packageKey && plan.currency===price.currency && plan.unitAmountMinor===price.unit_amount),
    monthlyIntervalMatches:Boolean(plan && plan.interval==="month" && plan.intervalCount===1 && price.recurring?.interval==="month" && price.recurring.interval_count===1),
  });
}
