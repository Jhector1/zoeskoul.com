\set ON_ERROR_STOP on
-- Run under the independent migration owner. No login credentials or memberships are provisioned.
BEGIN;
DO $roles$
DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['zoe_payment_product','zoe_payment_runtime','zoe_payment_operator','zoe_payment_import'] LOOP
   IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=n) THEN EXECUTE format('CREATE ROLE %I NOLOGIN',n);
   ELSIF EXISTS(SELECT FROM pg_roles WHERE rolname=n AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls))
     OR EXISTS(SELECT FROM pg_auth_members WHERE member=n::regrole) THEN RAISE EXCEPTION 'Unsafe existing role %',n;
   END IF;
 END LOOP;
END $roles$;
GRANT USAGE ON SCHEMA public TO zoe_payment_product,zoe_payment_runtime,zoe_payment_operator,zoe_payment_import;
REVOKE ALL ON "PaymentAuthority","PaymentAdmission","PaymentAuthorityAudit","PaymentArchive","PaymentCredential"
 FROM zoe_payment_product,zoe_payment_operator,zoe_payment_import,zoe_payment_runtime;
GRANT SELECT ON "PaymentAuthority" TO zoe_payment_product,zoe_payment_operator,zoe_payment_import,zoe_payment_runtime;
GRANT SELECT ON "PaymentAdmission","PaymentAuthorityAudit" TO zoe_payment_operator;
GRANT EXECUTE ON FUNCTION public.payment_transition(text,integer,text,text), public.payment_abandon(uuid,text) TO zoe_payment_operator;
GRANT EXECUTE ON FUNCTION public.payment_enter(text,uuid,text,text,text,text,text),public.payment_leave(uuid)
 TO zoe_payment_product,zoe_payment_runtime;
GRANT SELECT,INSERT ON "PaymentArchive" TO zoe_payment_import;
GRANT SELECT (id) ON "User" TO zoe_payment_import;
GRANT SELECT,INSERT ON "PaymentConnection","PaymentCredential" TO zoe_payment_import;
GRANT INSERT ON "PaymentAudit" TO zoe_payment_import;
GRANT SELECT,INSERT,UPDATE,DELETE ON "PaymentAuthorization","PaymentThrottle","PaymentNonce","PaymentCredential" TO zoe_payment_runtime;
GRANT SELECT,INSERT,UPDATE ON "PaymentConnection","PaymentBinding","PaymentOutbox","MerchantPayment","MerchantRefund","PaymentReceipt" TO zoe_payment_runtime;
GRANT SELECT,INSERT ON "PaymentAudit" TO zoe_payment_runtime;
GRANT SELECT ON "User","CodeProject","BuildProject","BuildDeployment","CommerceStore","CommerceOrder","CommerceOrderItem","CommerceProviderConnection","CommerceProviderRoute","CommerceInventoryReservation","CommerceInventoryItem","CommerceCart" TO zoe_payment_runtime;
GRANT UPDATE ("stripeCustomerId","billingCheckoutAttemptId","billingCheckoutReservedAt") ON "User" TO zoe_payment_runtime;
GRANT UPDATE ("paymentProviderRef","status","paymentStatus","placedAt","updatedAt") ON "CommerceOrder" TO zoe_payment_runtime;
GRANT UPDATE ON "CommerceInventoryReservation","CommerceInventoryItem","CommerceCart" TO zoe_payment_runtime;
GRANT SELECT,INSERT,UPDATE ON "StripeEvent","FeatureGrant","Subscription","PlatformSubscriptionHistoryReview",
 "PlatformBillingIdentity","PlatformProductCheckoutReservation","BillingPromotionCampaign","PlatformBuilderPeriodPayment",
 "PlatformBuilderUpgradePayment","PlatformBuilderUpgradeCommand","PlatformBuilderDowngradeCommand",
 "PlatformBuilderPaymentRiskBarrier","PlatformBuilderCatalogRevision","PlatformBuilderCatalogPriceBinding",
 "ZoeBuildAiCreditCheckoutAttempt","AiCreditWallet","AiCreditLot","AiCreditLedgerEntry","AiCreditPaymentRiskEvent",
 "AiCreditPaymentReversalSnapshot" TO zoe_payment_runtime;
GRANT SELECT ON "Subscription","FeatureGrant","AiCreditWallet","AiCreditLot","PlatformBillingIdentity" TO zoe_payment_product;
COMMIT;
