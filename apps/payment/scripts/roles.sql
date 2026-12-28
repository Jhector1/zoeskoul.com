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
GRANT INSERT,SELECT (id) ON "PaymentAudit" TO zoe_payment_import;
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
-- Serialize an approved, fully drained import with merchant handovers.
CREATE OR REPLACE FUNCTION public.payment_import_gate(env text,cluster_id text,db_name text,rev text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(18002,hashtext('merchant'));
 IF NOT pg_has_role(session_user,'zoe_payment_import','member')
    OR current_setting('transaction_isolation')<>'read committed'
    OR cluster_id IS DISTINCT FROM (SELECT system_identifier::text FROM pg_control_system())
    OR db_name IS DISTINCT FROM current_database()::text
    OR NOT EXISTS(SELECT FROM public."PaymentAuthority" WHERE domain='merchant' AND owner='frozen'
       AND environment::text=env AND generation::text=rev)
    OR EXISTS(SELECT FROM public."PaymentAdmission" WHERE domain='merchant')
 THEN RAISE EXCEPTION 'PAYMENT_IMPORT_FENCED'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.payment_import_gate(text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.payment_import_gate(text,text,text,text) TO zoe_payment_import;
COMMIT;
