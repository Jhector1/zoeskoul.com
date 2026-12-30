-- Supplemental migration under the independent schema owner, after roles.sql.
-- Review under the coordinated deployment lock. No credential or history rewrite.
BEGIN;
CREATE TABLE public.payment_store_vault (
  context text PRIMARY KEY CHECK (context ~ '^[a-f0-9]{64}$'),
  "keyId" text NOT NULL, encrypted text NOT NULL,
  legacy text UNIQUE, created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.payment_store_vault FROM PUBLIC, zoe_payment_product, zoe_payment_import, zoe_payment_operator;
GRANT SELECT,INSERT ON public.payment_store_vault TO zoe_payment_runtime;
CREATE TRIGGER payment_writer BEFORE INSERT OR UPDATE OR DELETE ON public.payment_store_vault
 FOR EACH STATEMENT EXECUTE FUNCTION public.payment_writer_guard('merchant');

-- A product holding the generic project key must not be able to retrieve
-- adopted envelopes, even after disconnect. The scoped adoption reader runs
-- as the independent table owner. Refuse pre-existing RLS rather than relax it.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_class WHERE oid='public."BuildSecret"'::regclass
    AND (relrowsecurity OR pg_has_role('zoeskoul_app',relowner,'member')))
 OR EXISTS(SELECT FROM pg_roles WHERE rolname='zoeskoul_app' AND (rolbypassrls OR rolsuper))
 THEN RAISE EXCEPTION 'STORE_SECRET_OWNERSHIP_REVIEW'; END IF;
END $$;
CREATE FUNCTION public.payment_project_secret_visible(ref text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM public.payment_store_vault WHERE legacy=ref)
 AND NOT EXISTS(SELECT FROM public."CommerceProviderConnection" WHERE provider='stripe'
 AND 'zoebuild-secret:v1:'||ref IN ("credentialsSecretRef","webhookSecretRef"))
$$;
ALTER TABLE public."BuildSecret" ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_secrets ON public."BuildSecret" FOR ALL
 USING (public.payment_project_secret_visible(id)) WITH CHECK (public.payment_project_secret_visible(id));

-- Restrict the extra column grants to Stripe and the admitted environment.
CREATE FUNCTION public.payment_store_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
DECLARE runtime boolean:=pg_has_role(session_user,'zoe_payment_runtime','member');
BEGIN
 IF runtime OR NEW.provider='stripe' OR OLD.provider='stripe' THEN
  IF NOT runtime OR TG_OP='DELETE' OR NEW.provider<>'stripe'
   OR (TG_OP='UPDATE' AND (OLD.provider<>'stripe' OR NEW."storeId"<>OLD."storeId" OR NEW.environment<>OLD.environment))
   OR NOT EXISTS(SELECT FROM public."PaymentAuthority" a JOIN public."PaymentAdmission" t
      ON t.domain=a.domain AND t.generation=a.generation AND t.actor=session_user
      WHERE a.domain='merchant' AND a.owner='payment' AND a.environment=NEW.environment)
   THEN RAISE EXCEPTION 'STORE_PAYMENT_FENCED'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.payment_store_write() FROM PUBLIC;
CREATE TRIGGER payment_store_connection BEFORE INSERT OR UPDATE OR DELETE ON public."CommerceProviderConnection"
 FOR EACH ROW EXECUTE FUNCTION public.payment_store_write();
GRANT INSERT (id,"storeId",provider,environment,status,"credentialsSecretRef","createdAt","updatedAt"),
 UPDATE (status,"credentialsSecretRef","webhookSecretRef","externalAccountRef","storefrontSecretRef","updatedAt")
 ON public."CommerceProviderConnection" TO zoe_payment_runtime;
COMMIT;
