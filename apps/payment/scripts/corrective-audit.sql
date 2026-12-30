-- psql. Require the reviewed system identifier and unchanged domain generations.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT (current_database()='zoeskoul' AND current_schema()='public' AND NOT pg_is_in_recovery()
 AND current_setting('server_version_num')::int/10000=17
 AND (SELECT system_identifier::text FROM pg_control_system())=:'system_id'
 AND (SELECT count(*)=2 AND bool_and(owner='payment' AND environment='live' AND
   CASE domain WHEN 'merchant' THEN generation::text=:'merchant' WHEN 'platform' THEN generation::text=:'platform' ELSE false END)
   FROM public."PaymentAuthority")
 AND NOT EXISTS(SELECT FROM public."PaymentAdmission")) AS stable \gset
\if :stable
 SELECT domain,generation,owner,environment FROM public."PaymentAuthority" ORDER BY domain;
 SELECT count(*) AS stores,count("credentialsSecretRef")+count("webhookSecretRef") AS refs
   FROM public."CommerceProviderConnection" WHERE environment='live' AND provider='stripe';
 SELECT count(*) AS pending FROM public."PaymentOutbox" WHERE "acknowledgedAt" IS NULL;
 SELECT status,count(*) FROM public."PaymentReceipt" GROUP BY status ORDER BY status;
\else
 SELECT 1/0 AS incorrect_cluster_or_authority;
\endif
COMMIT;
