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
GRANT UPDATE ("keyId",encrypted,"updatedAt") ON "PaymentCredential" TO zoe_payment_import;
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
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO zoe_payment_runtime,zoe_payment_product;
GRANT SELECT ON "BuildHostedActivation","UserPreferences","PlatformResourceReservation","ZoeBuildGenerationAccountAuthority","ZoeBuildGenerationSessionAuthority" TO zoe_payment_runtime;
GRANT SELECT,INSERT,UPDATE ON "TutoringCreditPurchase","TutoringCreditRefund","PlatformResourceAccount","PlatformResourceGrant","PlatformCapabilityPolicyRevision","PlatformCapabilityPolicyHead" TO zoe_payment_runtime;
GRANT SELECT,INSERT ON "TutoringCreditLedgerEntry" TO zoe_payment_runtime;
GRANT DELETE ON "PlatformProductCheckoutReservation" TO zoe_payment_runtime;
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
-- Legacy Stripe uses the existing encrypted store. A runtime cannot enumerate
-- unrelated project secrets or read them without a current merchant ticket.
CREATE OR REPLACE FUNCTION public.payment_store_secret(project text, secret_id text)
RETURNS TABLE(id text,"buildProjectId" text,algorithm varchar,"keyVersion" integer,iv bytea,"authTag" bytea,ciphertext bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.id,b."buildProjectId",b.algorithm,b."keyVersion",b.iv,b."authTag",b.ciphertext
 FROM public."BuildSecret" b WHERE b.id=secret_id AND b."buildProjectId"=project
 AND EXISTS(SELECT FROM public."CommerceProviderConnection" c
 JOIN public."CommerceStore" s ON s.id=c."storeId"
 JOIN public."PaymentAuthority" a ON a.domain='merchant' AND a.environment=c.environment AND a.owner='payment'
 JOIN public."PaymentAdmission" t ON t.actor=session_user AND t.domain=a.domain AND t.generation=a.generation
 WHERE s."buildProjectId"=project AND c.provider='stripe'
 AND 'zoebuild-secret:v1:'||b.id IN (c."credentialsSecretRef",c."webhookSecretRef"))
$$;
REVOKE ALL ON FUNCTION public.payment_store_secret(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.payment_store_secret(text,text) TO zoe_payment_runtime;
COMMIT;
