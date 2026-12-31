-- For a quiescent staging restore only. Run as a restricted audit reader before
-- and after the migration. Emits counts and aggregate change detectors only.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog,public;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL statement_timeout = '120s';
WITH watched(name) AS (
  VALUES ('User'), ('PlatformBusiness'), ('PlatformBusinessResource'), ('PlatformBusinessMember'), ('PlatformBusinessPermission'), ('MailTenant'), ('ZoeBuildGenerationAccountAuthority'), ('ZoeBuildGenerationSessionAuthority'), ('BuildProject'), ('CodeProject'), ('ZoeBuildChatLineage'), ('ZoeBuildChatMessage'),
    ('ZoeBuildAgentCheckpoint'), ('BuildMediaAsset'), ('BuildMediaGenerationJob'),
    ('AiCreditWallet'), ('AiCreditLot'), ('AiCreditReservation'), ('AiCreditReservationAllocation'),
    ('AiCreditLedgerEntry'), ('AiCreditProviderRequest'), ('AiCreditResultJournal'),
    ('AiCreditReconciliationCase'), ('MailProject'), ('MailPublication'), ('MailCampaign'),
    ('MailDesign'), ('MailConsent'), ('MailSuppression')
)
SELECT format(
  'SELECT %L, count(*), coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0) FROM public.%I t',
  name,name) FROM watched ORDER BY name
\gexec
SELECT 'unlinked-provider-requests', count(*)
  FROM "AiCreditProviderRequest" p LEFT JOIN "AiCreditReservation" r ON r.id=p."reservationId"
  WHERE r.id IS NULL;
SELECT 'reservation-totals', status, count(*), sum("maximumUnits"), sum("settledUnits")
  FROM "AiCreditReservation" GROUP BY status ORDER BY status;
COMMIT;
