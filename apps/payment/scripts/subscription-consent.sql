BEGIN;
CREATE TABLE public.payment_consent (
 id text PRIMARY KEY, scope text NOT NULL, command jsonb NOT NULL,
 expires timestamptz NOT NULL, consumed timestamptz
);
CREATE INDEX payment_consent_expiry ON public.payment_consent(expires);
CREATE TABLE public.payment_subscriber (
 scope text NOT NULL, subscriber text NOT NULL, buyer text NOT NULL,
 expires timestamptz NOT NULL, version integer NOT NULL DEFAULT 0,
 projection jsonb, acknowledged integer NOT NULL DEFAULT 0,
 PRIMARY KEY(scope,subscriber), CHECK(version>=acknowledged AND acknowledged>=0)
);
REVOKE ALL ON public.payment_consent,public.payment_subscriber FROM PUBLIC,zoe_payment_product,zoe_payment_operator,zoe_payment_import;
GRANT INSERT,SELECT,UPDATE(consumed),DELETE ON public.payment_consent TO zoe_payment_runtime;
GRANT INSERT,SELECT,UPDATE(expires,version,projection,acknowledged) ON public.payment_subscriber TO zoe_payment_runtime;
CREATE TRIGGER payment_writer BEFORE INSERT OR UPDATE OR DELETE ON public.payment_consent
 FOR EACH STATEMENT EXECUTE FUNCTION public.payment_writer_guard('merchant');
CREATE TRIGGER payment_writer BEFORE INSERT OR UPDATE OR DELETE ON public.payment_subscriber
 FOR EACH STATEMENT EXECUTE FUNCTION public.payment_writer_guard('merchant');
COMMIT;
