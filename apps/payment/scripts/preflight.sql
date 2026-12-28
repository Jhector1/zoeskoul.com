\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='60s';
SELECT current_database(),current_user,current_schema(),pg_is_in_recovery(),
 to_regprocedure('public.zoebuild_reviewed_legacy_subscription(text)') IS NOT NULL AS history_function;
-- Compare with writers drained. Aggregate fingerprints avoid exporting customer identifiers.
SELECT format(
 'SELECT %L AS relation, count(*) AS records, bit_xor(hashtextextended(to_jsonb(t)::text, 18)) AS fingerprint FROM %I t',
 name,name) FROM unnest(ARRAY['User','Subscription','PlatformBillingIdentity','PlatformSubscriptionHistoryReview',
 'PlatformBuilderPeriodPayment','PlatformBuilderUpgradePayment','PlatformBuilderUpgradeCommand',
 'PlatformBuilderDowngradeCommand','StripeEvent','FeatureGrant','AiCreditWallet','AiCreditLot','AiCreditLedgerEntry',
 'AiCreditPaymentRiskEvent','AiCreditPaymentReversalSnapshot','ZoeBuildAiCreditCheckoutAttempt',
 'CommerceProviderConnection','CommerceProviderRoute','CommerceOrder']) AS name ORDER BY name \gexec
SELECT kind,count(*),sum("grantedUnits"),sum("availableUnits"),sum("reservedUnits"),sum("consumedUnits"),
 sum("expiredUnits"),sum("reversedUnits") FROM "AiCreditLot" GROUP BY kind ORDER BY kind;
SELECT livemode,status,count(*) FROM "StripeEvent" GROUP BY livemode,status ORDER BY livemode,status;
SELECT provider,environment,status,count(*),count("externalAccountRef") AS mapped
 FROM "CommerceProviderConnection" GROUP BY provider,environment,status ORDER BY provider,environment,status;
SELECT count(*) AS mismatched_customer_links FROM "Subscription" s JOIN "User" u ON s."userId"=u.id
 WHERE s."stripeCustomerId" IS DISTINCT FROM u."stripeCustomerId";
COMMIT;
