-- Additive, local-pilot data resource. No existing project or account is changed.
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE "BuildNativeDataRecord" (
  "resourceId" TEXT NOT NULL,
  "collection" VARCHAR(64) NOT NULL,
  "recordId" VARCHAR(128) NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  "payload" JSONB NOT NULL CHECK (jsonb_typeof("payload") = 'object'),
  "retainedPayloadBytes" BIGINT NOT NULL DEFAULT 0 CHECK ("retainedPayloadBytes" > 0 AND "retainedPayloadBytes" <= 262144),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "BuildNativeDataRecord_pkey" PRIMARY KEY ("resourceId", "collection", "recordId"),
  CONSTRAINT "BuildNativeDataRecord_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "BuildResource"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BuildNativeDataRecord_key_valid" CHECK ("collection" ~ '^[A-Za-z0-9_-]{1,64}$' AND "recordId" ~ '^[A-Za-z0-9_-]{1,128}$')
);
CREATE INDEX "BuildNativeDataRecord_page_idx" ON "BuildNativeDataRecord"("resourceId", collection COLLATE "C", "recordId" COLLATE "C");
-- Only one native data resource for a project. External database providers are unaffected.
CREATE UNIQUE INDEX "BuildResource_native_data_project_key" ON "BuildResource"("buildProjectId")
  WHERE type='database' AND provider='zoebuild-native-data-v1';
CREATE FUNCTION zoebuild_meter_native_data_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW."resourceId",NEW.collection,NEW."recordId") IS DISTINCT FROM (OLD."resourceId",OLD.collection,OLD."recordId") THEN
      RAISE EXCEPTION 'NATIVE_DATA_RECORD_IDENTITY_IMMUTABLE';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "BuildResource" WHERE id=NEW."resourceId" AND type='database' AND provider='zoebuild-native-data-v1' AND status='ready') THEN
    RAISE EXCEPTION 'NATIVE_DATA_RESOURCE_SCOPE_INVALID';
  END IF;
  NEW."retainedPayloadBytes" := octet_length(convert_to(NEW."payload"::text,'UTF8'))::bigint
    + octet_length(convert_to(NEW.collection,'UTF8'))::bigint
    + octet_length(convert_to(NEW."recordId",'UTF8'))::bigint;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildNativeDataRecord_meter" BEFORE INSERT OR UPDATE OF "resourceId", "payload", "collection", "recordId", "retainedPayloadBytes"
ON "BuildNativeDataRecord" FOR EACH ROW EXECUTE FUNCTION zoebuild_meter_native_data_record();
-- Retained data must not be silently moved to another user's capacity account.
-- The trusted writer takes the same CodeProject row lock before creating data.
CREATE FUNCTION zoebuild_guard_native_data_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."ownerId" IS DISTINCT FROM OLD."ownerId" AND EXISTS (
    SELECT 1 FROM "BuildProject" b JOIN "BuildResource" r ON r."buildProjectId"=b.id
    JOIN "BuildNativeDataRecord" d ON d."resourceId"=r.id WHERE b."codeProjectId"=OLD.id
  ) THEN RAISE EXCEPTION 'NATIVE_DATA_OWNER_TRANSFER_REQUIRES_RECONCILIATION'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CodeProject_native_data_owner_guard" BEFORE UPDATE OF "ownerId" ON "CodeProject"
FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_native_data_owner();
CREATE FUNCTION zoebuild_guard_native_data_resource() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."buildProjectId",NEW.type,NEW.provider,NEW.status,NEW.id) IS DISTINCT FROM
     (OLD."buildProjectId",OLD.type,OLD.provider,OLD.status,OLD.id) AND EXISTS (
    SELECT 1 FROM "BuildNativeDataRecord" WHERE "resourceId"=OLD.id
  ) THEN RAISE EXCEPTION 'NATIVE_DATA_RESOURCE_CHANGE_REQUIRES_RECONCILIATION'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildResource_native_data_guard" BEFORE UPDATE OF "buildProjectId",type,provider,status,id ON "BuildResource"
FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_native_data_resource();
CREATE FUNCTION zoebuild_guard_native_data_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."codeProjectId",NEW.id) IS DISTINCT FROM (OLD."codeProjectId",OLD.id) AND EXISTS (
    SELECT 1 FROM "BuildResource" r JOIN "BuildNativeDataRecord" d ON d."resourceId"=r.id WHERE r."buildProjectId"=OLD.id
  ) THEN RAISE EXCEPTION 'NATIVE_DATA_PROJECT_CHANGE_REQUIRES_RECONCILIATION'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildProject_native_data_guard" BEFORE UPDATE OF "codeProjectId",id ON "BuildProject"
FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_native_data_project();
COMMIT;
