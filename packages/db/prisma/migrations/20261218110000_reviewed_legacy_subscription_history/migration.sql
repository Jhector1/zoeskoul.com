-- No automatic classifications, updates, grants, or backfill.
CREATE TABLE "PlatformSubscriptionHistoryReview" (
  "subscriptionId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "historicalCustomerId" TEXT NOT NULL,
  "reviewedCurrentCustomerId" TEXT NOT NULL,
  "reviewedPriceId" TEXT,
  "subscriptionUpdatedAt" TIMESTAMP(3) NOT NULL,
  "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedBy" TEXT NOT NULL,
  "evidenceReference" TEXT NOT NULL,
  CONSTRAINT "PlatformSubscriptionHistoryReview_pkey" PRIMARY KEY ("subscriptionId"),
  CONSTRAINT "PlatformSubscriptionHistoryReview_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PlatformSubscriptionHistoryReview_evidence_required" CHECK (
    length(btrim("reviewedBy")) > 0 AND length(btrim("evidenceReference")) > 0
    AND "historicalCustomerId" <> "reviewedCurrentCustomerId"
  )
);

-- The receipt only suppresses an orphaned, terminal, unclassified blocker.
-- A changed projection, customer, linked event, catalog binding or payment
-- invalidates the receipt automatically. This function cannot grant credits.
CREATE FUNCTION public.zoebuild_reviewed_legacy_subscription(subscription_row_id TEXT)
RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."Subscription" s
    JOIN public."User" u ON u.id=s."userId"
    JOIN public."PlatformSubscriptionHistoryReview" r ON r."subscriptionId"=s.id
    WHERE s.id=subscription_row_id
      AND s."billingProduct" IS NULL
      AND s.status='canceled'
      AND s."currentPeriodEnd" IS NULL AND s."trialEnd" IS NULL
      AND NOT s."cancelAtPeriodEnd"
      AND s."stripeCustomerId" <> u."stripeCustomerId"
      AND r."ownerId"=s."userId"
      AND r."historicalCustomerId"=s."stripeCustomerId"
      AND r."reviewedCurrentCustomerId"=u."stripeCustomerId"
      AND r."reviewedPriceId" IS NOT DISTINCT FROM s."priceId"
      AND r."subscriptionUpdatedAt"=s."updatedAt"
      AND NOT EXISTS (
        SELECT 1 FROM public."User" other WHERE other.id<>u.id
          AND other."stripeCustomerId"=s."stripeCustomerId"
      )
      AND NOT EXISTS (
        SELECT 1 FROM public."StripeEvent" e
        WHERE e."subscriptionId"=s."stripeSubscriptionId"
          OR e."objectId"=s."stripeSubscriptionId"
          OR (e."customerId"=s."stripeCustomerId" AND e.livemode)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public."PlatformBuilderPeriodPayment" p
        WHERE p."subscriptionId"=s."stripeSubscriptionId"
      )
      AND NOT EXISTS (
        SELECT 1 FROM public."PlatformBuilderCatalogPriceBinding" b
        WHERE b."priceId"=s."priceId"
      )
  );
$$;
