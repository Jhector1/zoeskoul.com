-- Durable allocation journal for independent PostgreSQL. No application data
-- or credentials are written to the platform database except encrypted vault entries.
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE UNIQUE INDEX "BuildResource_independent_postgres_project_key" ON "BuildResource"("buildProjectId") WHERE provider='zoebuild-independent-postgres-v1';
CREATE FUNCTION zoebuild_guard_independent_database_resource() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id text; runtime_id text; migration_id text;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.provider='zoebuild-independent-postgres-v1' THEN RAISE EXCEPTION 'APP_DATABASE_DEPROVISION_REQUIRED'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.provider='zoebuild-independent-postgres-v1' THEN
      IF (NEW.id,NEW."buildProjectId",NEW.type,NEW.provider,NEW."providerRef",NEW."secretRef",NEW.config::jsonb) IS DISTINCT FROM (OLD.id,OLD."buildProjectId",OLD.type,OLD.provider,OLD."providerRef",OLD."secretRef",OLD.config::jsonb)
        OR NOT (NEW.status=OLD.status OR (OLD.status='provisioning' AND NEW.status='ready')) THEN
        RAISE EXCEPTION 'APP_DATABASE_RECONCILIATION_REQUIRED';
      END IF;
    ELSIF NEW.provider='zoebuild-independent-postgres-v1' THEN RAISE EXCEPTION 'APP_DATABASE_JOURNAL_INSERT_REQUIRED';
    ELSE RETURN NEW; END IF;
  END IF;
  IF NEW.provider<>'zoebuild-independent-postgres-v1' THEN RETURN NEW; END IF;
  IF NEW.type<>'database' OR (TG_OP='INSERT' AND NEW.status<>'provisioning')
    OR (NEW.config::jsonb->>'schemaVersion') IS DISTINCT FROM '1'
    OR (NEW.config::jsonb->>'environment') IS DISTINCT FROM 'development'
    OR COALESCE(NEW."providerRef",'') !~ '^[a-f0-9]{32}$'
    OR NEW."providerRef" IS DISTINCT FROM (NEW.config::jsonb->>'allocationId')
    OR COALESCE(NEW.config::jsonb->>'clusterSystemId','') !~ '^[0-9]{1,20}$'
    OR COALESCE(NEW."secretRef",'') !~ '^zoebuild-secret:v1:[0-9a-f-]{36}$'
    OR COALESCE(NEW.config::jsonb->>'migrationSecretRef','') !~ '^zoebuild-secret:v1:[0-9a-f-]{36}$'
    OR NEW."secretRef" = (NEW.config::jsonb->>'migrationSecretRef') THEN RAISE EXCEPTION 'APP_DATABASE_JOURNAL_INVALID'; END IF;
  SELECT c."ownerId" INTO owner_id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=NEW."buildProjectId" FOR UPDATE OF b,c;
  IF owner_id IS NULL OR owner_id IS DISTINCT FROM (NEW.config::jsonb->>'ownerId') THEN RAISE EXCEPTION 'APP_DATABASE_OWNER_MISMATCH'; END IF;
  runtime_id := substring(NEW."secretRef" FROM 20);
  migration_id := substring(NEW.config::jsonb->>'migrationSecretRef' FROM 20);
  -- Lock vault rows to prevent concurrent deletion before the journal commits.
  PERFORM id FROM "BuildSecret" WHERE id IN (runtime_id,migration_id) AND "buildProjectId"=NEW."buildProjectId" ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM "BuildSecret" WHERE id IN (runtime_id,migration_id) AND "buildProjectId"=NEW."buildProjectId")<>2 THEN RAISE EXCEPTION 'APP_DATABASE_VAULT_REQUIRED'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildResource_independent_postgres_guard" BEFORE INSERT OR UPDATE OR DELETE ON "BuildResource" FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_independent_database_resource();
CREATE FUNCTION zoebuild_guard_independent_database_secret() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "BuildResource" WHERE provider='zoebuild-independent-postgres-v1' AND "buildProjectId"=OLD."buildProjectId" AND ("secretRef"='zoebuild-secret:v1:'||OLD.id OR config::jsonb->>'migrationSecretRef'='zoebuild-secret:v1:'||OLD.id)) THEN RAISE EXCEPTION 'APP_DATABASE_VAULT_RECONCILIATION_REQUIRED'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildSecret_independent_postgres_guard" BEFORE UPDATE OR DELETE ON "BuildSecret" FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_independent_database_secret();
CREATE FUNCTION zoebuild_guard_independent_database_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id,NEW."ownerId") IS DISTINCT FROM (OLD.id,OLD."ownerId") AND EXISTS (SELECT 1 FROM "BuildProject" b JOIN "BuildResource" r ON r."buildProjectId"=b.id WHERE b."codeProjectId"=OLD.id AND r.provider='zoebuild-independent-postgres-v1') THEN RAISE EXCEPTION 'APP_DATABASE_OWNER_RECONCILIATION_REQUIRED'; END IF; RETURN NEW;
END;
$$;
CREATE TRIGGER "CodeProject_independent_postgres_guard" BEFORE UPDATE OF id,"ownerId" ON "CodeProject" FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_independent_database_owner();
CREATE FUNCTION zoebuild_guard_independent_database_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id,NEW."codeProjectId") IS DISTINCT FROM (OLD.id,OLD."codeProjectId") AND EXISTS (SELECT 1 FROM "BuildResource" WHERE "buildProjectId"=OLD.id AND provider='zoebuild-independent-postgres-v1') THEN RAISE EXCEPTION 'APP_DATABASE_PROJECT_RECONCILIATION_REQUIRED'; END IF; RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildProject_independent_postgres_guard" BEFORE UPDATE OF id,"codeProjectId" ON "BuildProject" FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_independent_database_project();
COMMIT;
