-- After subscription-consent.sql. No seed rows or changes to commercial heads.
BEGIN;
CREATE TABLE public.payment_recurring (
 scope text NOT NULL, subscriber text NOT NULL, account text NOT NULL, product text NOT NULL,
 attempt text NOT NULL, price text NOT NULL, checkout text, customer text, subscription text,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(scope,subscriber), UNIQUE(account,checkout), UNIQUE(account,subscription),
 FOREIGN KEY(scope,subscriber) REFERENCES public.payment_subscriber(scope,subscriber)
);
CREATE TABLE public.payment_recurring_period (
 account text NOT NULL, subscription text NOT NULL, invoice text NOT NULL,
 intent text NOT NULL, charge text NOT NULL, price text NOT NULL, amount bigint NOT NULL CHECK(amount>0),
 starts timestamptz NOT NULL, ends timestamptz NOT NULL CHECK(ends>starts),
 PRIMARY KEY(account,invoice), UNIQUE(account,charge), UNIQUE(account,intent),
 UNIQUE(account,subscription,starts),
 FOREIGN KEY(account,subscription) REFERENCES public.payment_recurring(account,subscription)
);
REVOKE ALL ON public.payment_recurring,public.payment_recurring_period FROM PUBLIC,zoe_payment_product,zoe_payment_import,zoe_payment_operator;
GRANT INSERT,SELECT ON public.payment_recurring,public.payment_recurring_period TO zoe_payment_runtime;
GRANT UPDATE(checkout,customer,subscription) ON public.payment_recurring TO zoe_payment_runtime;
CREATE TRIGGER payment_writer BEFORE INSERT OR UPDATE OR DELETE ON public.payment_recurring
 FOR EACH STATEMENT EXECUTE FUNCTION public.payment_writer_guard('merchant');
CREATE TRIGGER payment_writer BEFORE INSERT OR UPDATE OR DELETE ON public.payment_recurring_period
 FOR EACH STATEMENT EXECUTE FUNCTION public.payment_writer_guard('merchant');
COMMIT;
