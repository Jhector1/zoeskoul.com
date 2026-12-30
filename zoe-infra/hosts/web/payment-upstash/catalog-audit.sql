-- Owner read-only comparison. Emit hashes and counts only.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL TIME ZONE 'UTC';
SELECT 1 / ((current_database()='zoeskoul' AND NOT pg_is_in_recovery()
             AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999
             AND (SELECT system_identifier::text FROM pg_control_system())=:'system_id')::int);
WITH rows AS (
    SELECT 'catalog' AS kind, to_jsonb(r)::text AS item FROM public."PlatformBuilderCatalogRevision" r
    UNION ALL SELECT 'bindings', to_jsonb(r)::text FROM public."PlatformBuilderCatalogPriceBinding" r
    UNION ALL SELECT 'heads', to_jsonb(r)::text FROM public."PlatformCapabilityPolicyHead" r
    UNION ALL SELECT 'policies', to_jsonb(r)::text FROM public."PlatformCapabilityPolicyRevision" r
    UNION ALL SELECT 'authority', to_jsonb(r)::text FROM public."PaymentAuthority" r
), expected(kind,n) AS (VALUES ('catalog',2), ('bindings',3), ('heads',5), ('policies',11), ('authority',2))
SELECT e.kind, count(r.item), encode(sha256(convert_to(string_agg(r.item,E'\n' ORDER BY r.item COLLATE "C"),'UTF8')),'hex'),
       1 / ((count(r.item)=e.n)::int)
FROM expected e LEFT JOIN rows r USING(kind) GROUP BY e.kind,e.n ORDER BY e.kind;
SELECT 1 / ((count(*)=2)::int) FROM public."PaymentAuthority"
WHERE owner='payment' AND environment='live' AND
  ((domain='platform' AND generation=:'platform'::int) OR
   (domain='merchant' AND generation=:'merchant'::int));
COMMIT;
