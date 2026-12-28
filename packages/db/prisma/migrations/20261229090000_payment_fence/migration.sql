-- V18B. No existing authority is assigned or enabled by this migration.
ALTER TABLE "PaymentAuthority" ADD COLUMN generation integer NOT NULL DEFAULT 1 CHECK(generation>0);
CREATE TABLE "PaymentAdmission" (
 id uuid PRIMARY KEY, domain text NOT NULL, generation int NOT NULL, actor text NOT NULL,
 "startedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "reviewAfter" timestamp(3) NOT NULL
);
CREATE INDEX "PaymentAdmission_domain_reviewAfter_idx" ON "PaymentAdmission"(domain,"reviewAfter");
CREATE TABLE "PaymentAuthorityAudit" (
 id bigserial PRIMARY KEY, domain text NOT NULL, generation int NOT NULL, actor text NOT NULL,
 action text NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "PaymentArchive" (
 source text NOT NULL, kind text NOT NULL, reference text NOT NULL,
 "organizationId" text NOT NULL, "ownerId" text NOT NULL, environment "CommerceProviderEnvironment" NOT NULL,
 digest text NOT NULL, payload jsonb NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(source,kind,reference)
);
CREATE INDEX "PaymentArchive_ownerId_environment_idx" ON "PaymentArchive"("ownerId",environment);

-- Serialize only the short admission/transition statements, never the provider request.
-- Dead process tickets are intentionally sticky. A timeout is not a drain.
CREATE FUNCTION public.payment_transition_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYMENT_ENROLLMENT_PERMANENT'; END IF;
 PERFORM pg_advisory_xact_lock(18002,hashtext(NEW.domain));
 IF TG_OP='UPDATE' THEN
   IF OLD.domain<>NEW.domain OR OLD.environment<>NEW.environment OR
      (OLD.owner='frozen')=(NEW.owner='frozen') OR NEW.generation<>OLD.generation+1
   THEN RAISE EXCEPTION 'PAYMENT_TRANSITION_INVALID'; END IF;
 ELSIF NEW.owner<>'frozen' OR NEW.generation<>1 THEN RAISE EXCEPTION 'PAYMENT_FREEZE_FIRST';
 END IF;
 IF NEW.owner<>'frozen' AND EXISTS(SELECT FROM public."PaymentAdmission" WHERE domain=NEW.domain)
 THEN RAISE EXCEPTION 'PAYMENT_DRAIN_REQUIRED'; END IF;
 NEW."updatedAt":=clock_timestamp();
 INSERT INTO public."PaymentAuthorityAudit"(domain,generation,actor,action)
 VALUES(NEW.domain,NEW.generation,session_user,NEW.owner);
 RETURN NEW;
END $$;
CREATE TRIGGER payment_transition BEFORE INSERT OR UPDATE OR DELETE ON "PaymentAuthority"
 FOR EACH ROW EXECUTE FUNCTION public.payment_transition_guard();

CREATE FUNCTION public.payment_transition(d text, expected integer, next_owner text, env text)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE result integer;
BEGIN
 IF expected=0 THEN
   INSERT INTO public."PaymentAuthority"(domain,owner,environment,generation,"updatedAt")
   VALUES(d,next_owner,env::public."CommerceProviderEnvironment",1,clock_timestamp()) RETURNING generation INTO result;
 ELSE
   UPDATE public."PaymentAuthority" SET owner=next_owner,generation=generation+1
     WHERE domain=d AND generation=expected AND environment::text=env RETURNING generation INTO result;
 END IF;
 IF result IS NULL THEN RAISE EXCEPTION 'PAYMENT_STALE_GENERATION'; END IF;
 RETURN result;
END $$;

CREATE FUNCTION public.payment_enter(d text, ticket uuid, side text, env text, revision text, cluster_id text, db_name text)
 RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE a public."PaymentAuthority"; actual text;
BEGIN
 IF d IS NULL OR d NOT IN ('platform','merchant') OR side IS NULL OR side NOT IN ('product','payment','legacy')
    OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed'
 THEN RAISE EXCEPTION 'PAYMENT_CONTEXT'; END IF;
 PERFORM pg_advisory_xact_lock(18002,hashtext(d));
 SELECT * INTO a FROM public."PaymentAuthority" WHERE domain=d;
 IF NOT FOUND THEN
   IF side='payment' OR coalesce(revision,'')<>'' THEN RAISE EXCEPTION 'PAYMENT_NOT_ENROLLED'; END IF;
   actual:='legacy';
 ELSE
   IF a.owner='frozen' OR revision IS DISTINCT FROM a.generation::text OR env IS DISTINCT FROM a.environment::text
     OR db_name IS DISTINCT FROM current_database()::text
     OR cluster_id IS DISTINCT FROM (SELECT system_identifier::text FROM pg_control_system())
   THEN RAISE EXCEPTION 'PAYMENT_FENCED'; END IF;
   actual:=a.owner;
   IF side='payment' AND NOT pg_has_role(session_user,'zoe_payment_runtime','member') THEN RAISE EXCEPTION 'PAYMENT_ROLE'; END IF;
   IF side<>'payment' AND NOT pg_has_role(session_user,'zoe_payment_product','member') THEN RAISE EXCEPTION 'PRODUCT_ROLE'; END IF;
   IF side='product' AND actual='payment' THEN RETURN 'delegate'; END IF;
   IF (side='payment')<>(actual='payment') THEN RAISE EXCEPTION 'PAYMENT_OWNER'; END IF;
 END IF;
 IF (SELECT count(*) FROM public."PaymentAdmission" WHERE domain=d)>=256 THEN RAISE EXCEPTION 'PAYMENT_CAPACITY'; END IF;
 INSERT INTO public."PaymentAdmission"(id,domain,generation,actor,"reviewAfter")
 VALUES(ticket,d,coalesce(a.generation,0),session_user,clock_timestamp()+interval '5 minutes');
 RETURN actual;
END $$;
CREATE FUNCTION public.payment_leave(ticket uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM public."PaymentAdmission" WHERE id=ticket AND actor=session_user;
 RETURN FOUND;
END $$;
CREATE FUNCTION public.payment_abandon(ticket uuid, evidence text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
DECLARE entry public."PaymentAdmission";
BEGIN
 IF evidence IS NULL OR evidence !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'EVIDENCE_REQUIRED'; END IF;
 DELETE FROM public."PaymentAdmission" t USING public."PaymentAuthority" a
 WHERE t.id=ticket AND a.domain=t.domain AND a.owner='frozen' AND t."reviewAfter"<clock_timestamp() RETURNING t.* INTO entry;
 IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_UNRESOLVED'; END IF;
 INSERT INTO public."PaymentAuthorityAudit"(domain,generation,actor,action)
 VALUES(entry.domain,entry.generation,session_user,'abandon:'||ticket::text||':'||evidence);
END $$;
REVOKE ALL ON FUNCTION public.payment_transition(text,integer,text,text), public.payment_abandon(uuid,text),
 public.payment_enter(text,uuid,text,text,text,text,text), public.payment_leave(uuid), public.payment_transition_guard() FROM PUBLIC;
REVOKE ALL ON "PaymentAuthority","PaymentAdmission","PaymentAuthorityAudit","PaymentCredential","PaymentArchive" FROM PUBLIC;

-- A grant inherited by an old replica must not authorize a financial write.
CREATE FUNCTION public.payment_writer_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
DECLARE d text:=TG_ARGV[0]; a public."PaymentAuthority";
BEGIN
 SELECT * INTO a FROM public."PaymentAuthority" WHERE domain=d;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF a.owner='frozen' AND TG_TABLE_NAME IN ('PaymentCredential','PaymentConnection','PaymentAudit','PaymentArchive')
    AND pg_has_role(session_user,'zoe_payment_import','member') THEN RETURN NULL; END IF;
 IF a.owner='frozen' OR NOT pg_has_role(session_user,CASE WHEN a.owner='payment' THEN 'zoe_payment_runtime' ELSE 'zoe_payment_product' END,'member')
    OR NOT EXISTS(SELECT 1 FROM public."PaymentAdmission" x WHERE x.domain=d AND x.actor=session_user AND x.generation=a.generation)
 THEN RAISE EXCEPTION 'PAYMENT_WRITE_DENIED'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.payment_writer_guard() FROM PUBLIC;
DO $guard$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['Subscription','StripeEvent','PlatformBillingIdentity','PlatformProductCheckoutReservation',
  'BillingPromotionCampaign','PlatformBuilderPaymentRiskBarrier','PlatformBuilderPeriodPayment','PlatformBuilderUpgradePayment',
  'PlatformBuilderUpgradeCommand','PlatformBuilderDowngradeCommand','PlatformSubscriptionHistoryReview','ZoeBuildAiCreditCheckoutAttempt',
  'AiCreditPaymentRiskEvent','AiCreditPaymentReversalSnapshot','PlatformBuilderCatalogPriceBinding','PlatformBuilderCatalogRevision'] LOOP
  EXECUTE format('CREATE TRIGGER payment_writer BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.payment_writer_guard(''platform'')',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['PaymentConnection','PaymentBinding','PaymentCredential','PaymentReceipt','PaymentOutbox','PaymentAudit','PaymentArchive','MerchantRefund','MerchantPayment','PaymentAuthorization'] LOOP
  EXECUTE format('CREATE TRIGGER payment_writer BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.payment_writer_guard(''merchant'')',t);
 END LOOP;
END $guard$;
