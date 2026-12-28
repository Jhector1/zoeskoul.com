\set ON_ERROR_STOP on
-- Operator only. psql -XAtq with output restricted to a private file.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT json_build_object('kind','Organization','payload',row_to_json(r))
FROM (SELECT "id","createdAt","updatedAt" FROM "Organization" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','MerchantOnboardingClaim','payload',row_to_json(r))
FROM (SELECT "userId","organizationId","createdAt" FROM "MerchantOnboardingClaim" ORDER BY "userId" COLLATE "C") r;
SELECT json_build_object('kind','IntegrationConnection','payload',row_to_json(r))
FROM (SELECT "id","organizationId","provider","accountRef","status","paymentEnvironment","verifiedAt","createdAt","updatedAt" FROM "IntegrationConnection" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','MerchantProviderCredential','payload',row_to_json(r))
FROM (SELECT "id","organizationId","connectionId","expiresAt","refreshLeaseId","createdAt","updatedAt" FROM "MerchantProviderCredential" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','Order','payload',row_to_json(r))
FROM (SELECT "id","organizationId","storeId","status","currency","subtotalMinor","taxMinor","shippingMinor","totalMinor","createdAt","updatedAt" FROM "Order" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','Payment','payload',row_to_json(r))
FROM (SELECT "id","organizationId","orderId","provider","providerAccount","providerPaymentId","amountMinor","currency","status","createdAt" FROM "Payment" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','PaymentRefund','payload',row_to_json(r))
FROM (SELECT "id","organizationId","paymentId","provider","providerAccount","providerRefundId","providerChargeId","amountMinor","currency","status","createdAt","updatedAt" FROM "PaymentRefund" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','ProviderEvent','payload',row_to_json(r))
FROM (SELECT "id","organizationId","provider","providerEventId","receivedAt","status","attempts","processedAt","failureCode" FROM "ProviderEvent" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','CheckoutAttempt','payload',row_to_json(r))
FROM (SELECT "id","organizationId","storeId","orderId","connectionId","idempotencyKeyHash","requestFingerprint","status","expiresAt","providerSessionId","createdAt","updatedAt" FROM "CheckoutAttempt" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','ExternalCommerceCheckout','payload',row_to_json(r))
FROM (SELECT "id","organizationId","storeId","connectionId","provider","environment","merchantId","locationId","attemptKeyHash","requestFingerprint","currency","subtotalMinor","taxMinor","shippingMinor","totalMinor","status","providerPaymentLinkId","providerOrderId","verifiedProviderPaymentId","createdAt","updatedAt" FROM "ExternalCommerceCheckout" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','SquareSandboxCheckoutBinding','payload',row_to_json(r))
FROM (SELECT "id","organizationId","storeId","checkoutAttemptId","orderId","connectionId","merchantId","locationId","paymentLinkId","squareOrderId","verifiedPaymentId","amountMinor","currency","requestFingerprint","createdAt" FROM "SquareSandboxCheckoutBinding" ORDER BY "id" COLLATE "C") r;
SELECT json_build_object('kind','SquareSandboxCheckoutRecovery','payload',row_to_json(r))
FROM (SELECT "id","organizationId","storeId","checkoutAttemptId","phase","lastReason","paymentId","runCount","nextAttemptAt","leaseId","leaseUntil","retirementIntentAt","retirementReturnedAt","postDeleteEvidenceAt","createdAt","updatedAt" FROM "SquareSandboxCheckoutRecovery" ORDER BY "id" COLLATE "C") r;
COMMIT;
