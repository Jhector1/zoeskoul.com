-- Routine Payment service maintenance is independent of financial authority.
-- Never expire or abandon an existing admission on behalf of a release.
BEGIN;
CREATE TABLE public."PaymentReleaseFence" (
    token TEXT PRIMARY KEY CHECK (token ~ '^[0-9a-f]{64}$'),
    "activeSlot" INTEGER UNIQUE,
    "platformGeneration" INTEGER NOT NULL CHECK ("platformGeneration" > 0),
    "merchantGeneration" INTEGER NOT NULL CHECK ("merchantGeneration" > 0),
    actor TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    CONSTRAINT "PaymentReleaseFence_state_check" CHECK (
        ("activeSlot" IS NOT DISTINCT FROM 1 AND "releasedAt" IS NULL)
        OR ("activeSlot" IS NULL AND "releasedAt" IS NOT NULL)
    )
);
REVOKE ALL ON TABLE public."PaymentReleaseFence" FROM PUBLIC;

-- Reuse the authority/admission lock namespace from payment_fence. Acquire
-- both domains in a fixed order, with no provider call inside the transaction.
CREATE FUNCTION public.payment_release_lock() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
BEGIN
    IF pg_is_in_recovery() OR current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'PAYMENT_RELEASE_CONTEXT';
    END IF;
    PERFORM pg_advisory_xact_lock(18002,hashtext('merchant'));
    PERFORM pg_advisory_xact_lock(18002,hashtext('platform'));
END $$;

CREATE FUNCTION public.payment_release_authority(p integer, m integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF p IS NULL OR m IS NULL OR p<=0 OR m<=0 OR
       (SELECT count(*) FROM public."PaymentAuthority")<>2 OR
       NOT EXISTS (SELECT FROM public."PaymentAuthority" WHERE domain='platform' AND owner='payment' AND environment::text='live' AND generation=p) OR
       NOT EXISTS (SELECT FROM public."PaymentAuthority" WHERE domain='merchant' AND owner='payment' AND environment::text='live' AND generation=m) THEN
        RAISE EXCEPTION 'PAYMENT_RELEASE_AUTHORITY_DRIFT';
    END IF;
END $$;

CREATE FUNCTION public.payment_release_operator(t text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF t IS NULL OR t !~ '^[0-9a-f]{64}$' OR
       session_user <> 'zoeskoul_payment_operator' OR
       NOT pg_has_role(session_user,'zoe_payment_operator','member') THEN
        RAISE EXCEPTION 'PAYMENT_RELEASE_OPERATOR_REQUIRED';
    END IF;
END $$;

-- A trigger at the actual ticket insertion boundary also protects the old
-- running image. Product-side delegation does not mint a writer ticket.
-- Already-admitted operations may continue and call payment_leave normally.
CREATE FUNCTION public.payment_release_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE d text;
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'PAYMENT_RELEASE_CONTEXT';
    END IF;
    IF TG_OP='DELETE' THEN d:=OLD.domain; ELSE d:=NEW.domain; END IF;
    PERFORM pg_advisory_xact_lock(18002,hashtext(d));
    IF EXISTS (SELECT FROM public."PaymentReleaseFence" WHERE "activeSlot"=1) THEN
        RAISE EXCEPTION 'PAYMENT_RELEASE_FENCED';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER payment_release_guard BEFORE INSERT ON public."PaymentAdmission"
FOR EACH ROW EXECUTE FUNCTION public.payment_release_guard();
CREATE TRIGGER payment_release_guard BEFORE INSERT OR UPDATE OR DELETE ON public."PaymentAuthority"
FOR EACH ROW EXECUTE FUNCTION public.payment_release_guard();

-- The token is an approved controller plan hash. Exact retries are safe; a
-- historical released token can never fence a later release.
CREATE FUNCTION public.payment_release_fence_begin(t text, p integer, m integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE f public."PaymentReleaseFence";
BEGIN
    PERFORM public.payment_release_operator(t);
    PERFORM public.payment_release_lock();
    PERFORM public.payment_release_authority(p,m);
    SELECT * INTO f FROM public."PaymentReleaseFence" WHERE token=t;
    IF FOUND THEN
        IF f.actor<>session_user OR f."platformGeneration"<>p OR f."merchantGeneration"<>m OR f."activeSlot" IS DISTINCT FROM 1 THEN
            RAISE EXCEPTION 'PAYMENT_RELEASE_TOKEN_CONFLICT';
        END IF;
        RETURN 'fenced';
    END IF;
    IF EXISTS (SELECT FROM public."PaymentReleaseFence" WHERE "activeSlot"=1) THEN
        RAISE EXCEPTION 'PAYMENT_RELEASE_ALREADY_FENCED';
    END IF;
    INSERT INTO public."PaymentReleaseFence"(token,"activeSlot","platformGeneration","merchantGeneration",actor)
    VALUES(t,1,p,m,session_user);
    RETURN 'fenced';
END $$;

CREATE FUNCTION public.payment_release_fence_status(t text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE f public."PaymentReleaseFence"; admissions bigint;
BEGIN
    PERFORM public.payment_release_operator(t);
    PERFORM public.payment_release_lock();
    SELECT * INTO f FROM public."PaymentReleaseFence" WHERE token=t;
    IF NOT FOUND OR f.actor<>session_user THEN RAISE EXCEPTION 'PAYMENT_RELEASE_UNKNOWN_TOKEN'; END IF;
    IF f."activeSlot"=1 THEN
        PERFORM public.payment_release_authority(f."platformGeneration",f."merchantGeneration");
    END IF;
    SELECT count(*) INTO admissions FROM public."PaymentAdmission";
    RETURN jsonb_build_object('token',t,'state',CASE WHEN f."activeSlot"=1 THEN 'fenced' ELSE 'released' END,
        'platformGeneration',f."platformGeneration",'merchantGeneration',f."merchantGeneration",'admissions',admissions);
END $$;

-- The owning deployment controller must verify candidate/rollback identity,
-- health and relay/ingress continuity BEFORE requesting release. This DB
-- primitive checks the immutable token and drain, not Docker or Stripe.
CREATE FUNCTION public.payment_release_fence_finish(t text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE f public."PaymentReleaseFence";
BEGIN
    PERFORM public.payment_release_operator(t);
    PERFORM public.payment_release_lock();
    SELECT * INTO f FROM public."PaymentReleaseFence" WHERE token=t;
    IF NOT FOUND OR f.actor<>session_user THEN RAISE EXCEPTION 'PAYMENT_RELEASE_UNKNOWN_TOKEN'; END IF;
    IF f."activeSlot" IS NULL THEN RETURN 'released'; END IF;
    PERFORM public.payment_release_authority(f."platformGeneration",f."merchantGeneration");
    IF EXISTS (SELECT FROM public."PaymentAdmission") THEN RAISE EXCEPTION 'PAYMENT_RELEASE_NOT_DRAINED'; END IF;
    UPDATE public."PaymentReleaseFence" SET "activeSlot"=NULL,"releasedAt"=clock_timestamp() WHERE token=t;
    RETURN 'released';
END $$;

-- Strip inherited default ACLs on the new objects, not only PUBLIC. The
-- historical role bootstrap may run after migrations on a fresh database.
DO $acl$
DECLARE r record;
BEGIN
    FOR r IN SELECT DISTINCT a.grantee, c.relowner FROM pg_class c
        CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
        WHERE c.oid='public."PaymentReleaseFence"'::regclass AND a.grantee<>c.relowner
    LOOP
        EXECUTE 'REVOKE ALL ON TABLE public."PaymentReleaseFence" FROM ' ||
            CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END || ' CASCADE';
    END LOOP;
    FOR r IN SELECT DISTINCT p.oid, a.grantee FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('payment_release_lock','payment_release_authority',
          'payment_release_operator','payment_release_guard','payment_release_fence_begin','payment_release_fence_status','payment_release_fence_finish')
          AND a.grantee<>p.proowner
    LOOP
        EXECUTE 'REVOKE ALL ON FUNCTION ' || r.oid::regprocedure || ' FROM ' ||
            CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END || ' CASCADE';
    END LOOP;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='zoe_payment_operator') THEN
        GRANT EXECUTE ON FUNCTION public.payment_release_fence_begin(text,integer,integer),
          public.payment_release_fence_status(text),public.payment_release_fence_finish(text) TO zoe_payment_operator;
    END IF;
END $acl$;
COMMIT;
