\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT current_database(),current_schema(),current_user;
SELECT c.provider,c."paymentEnvironment",c.status,count(*),count(v.id) AS vault_count,
 count(v."refreshLeaseId") AS active_or_unresolved_leases
 FROM "IntegrationConnection" c LEFT JOIN "MerchantProviderCredential" v
 ON v."connectionId"=c.id AND v."organizationId"=c."organizationId"
 GROUP BY c.provider,c."paymentEnvironment",c.status;
SELECT format('SELECT %L AS relation, count(*) AS records, bit_xor(hashtextextended(to_jsonb(t)::text, 18)) AS fingerprint FROM %I t',
 name,name) FROM unnest(ARRAY['IntegrationConnection','MerchantProviderCredential','Order','Payment','PaymentRefund',
 'CheckoutAttempt','ProviderEvent','ExternalCommerceCheckout','SquareSandboxCheckoutBinding','SquareSandboxCheckoutRecovery']) AS name
 ORDER BY name \gexec
COMMIT;
