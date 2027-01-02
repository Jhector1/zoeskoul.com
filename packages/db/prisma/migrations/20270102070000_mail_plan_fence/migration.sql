BEGIN;
-- Issuance belongs exclusively to ZoePayment. Invalidate the derived projection
-- in the transaction changing its source, even while the sweep is offline.
CREATE FUNCTION public.mail_invalidate_plan() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE owner_id text;
BEGIN
 IF TG_TABLE_NAME='PlatformCapabilityPolicyHead' THEN
   IF OLD.product<>'mail_resources' OR (TG_OP='UPDATE' AND OLD."revisionId"=NEW."revisionId") THEN RETURN NULL; END IF;
   UPDATE public."PlatformResourceGrant" SET "revokedAt"=timezone('UTC',clock_timestamp())
   WHERE "sourceKey" LIKE 'mail-plan:v1:%' AND "revokedAt" IS NULL;
   RETURN NULL;
 ELSIF TG_TABLE_NAME='PlatformBuilderPaymentRiskBarrier' THEN
   FOR owner_id IN SELECT l."userId" FROM public."AiCreditLot" l JOIN (
      SELECT "lotId" FROM public."PlatformBuilderPeriodPayment" WHERE "paymentIntentId"=NEW."paymentIntentId"
      UNION SELECT "lotId" FROM public."PlatformBuilderUpgradePayment" WHERE "paymentIntentId"=NEW."paymentIntentId"
   ) p ON l.id=p."lotId" LOOP
     PERFORM pg_advisory_xact_lock(21003,hashtext(owner_id));
     UPDATE public."PlatformResourceGrant" SET "revokedAt"=timezone('UTC',clock_timestamp())
      WHERE "userId"=owner_id AND "sourceKey" LIKE 'mail-plan:v1:%' AND "revokedAt" IS NULL;
   END LOOP;
   RETURN NULL;
 ELSIF TG_TABLE_NAME='User' THEN
   IF NEW."stripeCustomerId" IS NOT DISTINCT FROM OLD."stripeCustomerId" THEN RETURN NULL; END IF;
   owner_id:=OLD.id;
 ELSIF TG_TABLE_NAME='PlatformResourceGrant' THEN
   IF OLD.resource<>'build_managed_binary_bytes' OR OLD."revokedAt" IS NOT NULL THEN RETURN NULL; END IF;
   owner_id:=OLD."userId";
 ELSIF TG_TABLE_NAME='AiCreditWallet' THEN
   IF NEW."riskFrozenAt" IS NULL THEN RETURN NULL; END IF;
   owner_id:=NEW."userId";
 ELSE
   IF TG_OP='UPDATE' AND (NEW."userId",NEW.status,NEW."currentPeriodEnd",NEW."trialEnd",NEW."priceId",NEW."stripeCustomerId",NEW."billingProduct",NEW."stripeSubscriptionId")
      IS NOT DISTINCT FROM (OLD."userId",OLD.status,OLD."currentPeriodEnd",OLD."trialEnd",OLD."priceId",OLD."stripeCustomerId",OLD."billingProduct",OLD."stripeSubscriptionId") THEN RETURN NULL; END IF;
   owner_id:=CASE WHEN TG_OP='INSERT' THEN NEW."userId" ELSE OLD."userId" END;
 END IF;
 PERFORM pg_advisory_xact_lock(21003,hashtext(owner_id));
 UPDATE public."PlatformResourceGrant" SET "revokedAt"=timezone('UTC',clock_timestamp())
 WHERE "userId"=owner_id AND "sourceKey" LIKE 'mail-plan:v1:%' AND "revokedAt" IS NULL;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.mail_invalidate_plan() FROM PUBLIC;
CREATE TRIGGER mail_plan_subscription AFTER INSERT OR UPDATE OR DELETE ON public."Subscription" FOR EACH ROW EXECUTE FUNCTION public.mail_invalidate_plan();
CREATE TRIGGER mail_plan_customer AFTER UPDATE OF "stripeCustomerId" ON public."User" FOR EACH ROW EXECUTE FUNCTION public.mail_invalidate_plan();
CREATE TRIGGER mail_plan_wallet AFTER INSERT OR UPDATE OF "riskFrozenAt" ON public."AiCreditWallet" FOR EACH ROW EXECUTE FUNCTION public.mail_invalidate_plan();
CREATE TRIGGER mail_plan_risk AFTER INSERT ON public."PlatformBuilderPaymentRiskBarrier" FOR EACH ROW EXECUTE FUNCTION public.mail_invalidate_plan();
CREATE TRIGGER mail_plan_storage AFTER UPDATE OF "revokedAt" OR DELETE ON public."PlatformResourceGrant" FOR EACH ROW EXECUTE FUNCTION public.mail_invalidate_plan();
CREATE TRIGGER mail_plan_revision AFTER UPDATE OR DELETE ON public."PlatformCapabilityPolicyHead" FOR EACH ROW EXECUTE FUNCTION public.mail_invalidate_plan();
COMMIT;
