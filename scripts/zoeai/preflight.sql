-- Run as the proposed runtime principal with psql -X -v ON_ERROR_STOP=1.
BEGIN READ ONLY;
DO $check$
DECLARE relation text;
BEGIN
  IF current_setting('TimeZone') NOT IN ('UTC','Etc/UTC') THEN
    RAISE EXCEPTION 'ZoeAI requires a UTC session';
  END IF;
  FOREACH relation IN ARRAY ARRAY['ZoeAiWorkspaceAccess','ZoeAiActiveGrant','ZoeAiBoundRequest','ZoeAiAuthorizedProject','ZoeAiFundedMedia','ZoeAiPrivateImage'] LOOP
    EXECUTE format('SELECT * FROM %I LIMIT 0',relation);
    IF has_table_privilege(quote_ident(relation),'INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'Unexpected write privilege on %',relation;
    END IF;
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['PlatformBusinessMember','PlatformBusinessPermission','MailTenant','AiCreditReservation','AiCreditProviderRequest','CodeProject','BuildProject','User','BuildMediaGenerationJob','BuildMediaAsset'] LOOP
    IF has_table_privilege(quote_ident(relation),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
      RAISE EXCEPTION 'Unexpected access to %',relation;
    END IF;
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['ZoeAiNonce','ZoeAiAttempt','ZoeAiFrame'] LOOP
    EXECUTE format('SELECT * FROM %I LIMIT 0',relation);
    IF NOT has_table_privilege(quote_ident(relation),'INSERT') OR NOT has_table_privilege(quote_ident(relation),
      CASE WHEN relation='ZoeAiAttempt' THEN 'UPDATE' ELSE 'DELETE' END) THEN
      RAISE EXCEPTION 'Missing queue privilege on %',relation;
    END IF;
  END LOOP;
  IF has_table_privilege('"ZoeAiAttempt"','DELETE,TRUNCATE') THEN RAISE EXCEPTION 'Attempt tombstones must survive'; END IF;
END $check$;
SELECT lane,state,count(*) AS attempts,min(deadline) AS earliest_deadline
  FROM "ZoeAiAttempt" WHERE finished IS NULL GROUP BY lane,state ORDER BY lane,state;
COMMIT;
