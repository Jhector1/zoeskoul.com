-- Initial reviewed V1 offer configuration. Reuse the existing revision/head
-- store. Future changes are authorized publications, not migrations.
BEGIN;
SET LOCAL lock_timeout = '5s';
INSERT INTO "PlatformCapabilityPolicyRevision" (id,product,configuration,"publishedBy")
VALUES ('builder-v1-commercial-20261214','builder_commercial',
 '{"schemaVersion":1,"freeMonthlyCredits":"30","paidOffers":{"basic":{"monthlyCredits":"300","nativeStorageBytes":"10737418240","unitAmountMinor":1500},"intermediate":{"monthlyCredits":"1000","nativeStorageBytes":"26843545600","unitAmountMinor":3500},"advanced":{"monthlyCredits":"3000","nativeStorageBytes":"107374182400","unitAmountMinor":7900}}}'::jsonb,
 'migration:20261214230000');
INSERT INTO "PlatformCapabilityPolicyHead" (product,"revisionId")
VALUES ('builder_commercial','builder-v1-commercial-20261214');
COMMIT;
