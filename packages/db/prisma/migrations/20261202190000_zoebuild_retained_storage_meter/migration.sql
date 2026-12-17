-- Internal logical retained-payload meter. No changes to resource accounts,
-- grants, reservations or credit balances. Source tables remain authoritative.
-- CodeProject / CodeProjectRevision are shared with Learning; measure rows
-- there too, but the ZoeBuild inventory counts only rows joined to BuildProject.
-- A single migration transaction prevents unmetered writes during backfill.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE "CodeProject"
  ADD COLUMN "retainedPayloadBytes" BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT "CodeProject_retained_payload_bytes_nonnegative"
    CHECK ("retainedPayloadBytes" >= 0);
CREATE FUNCTION zoebuild_meter_code_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."retainedPayloadBytes" := octet_length(convert_to(NEW."workspace"::text, 'UTF8'))::bigint;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CodeProject_retained_payload_meter"
  BEFORE INSERT OR UPDATE OF "workspace", "retainedPayloadBytes" ON "CodeProject"
  FOR EACH ROW EXECUTE FUNCTION zoebuild_meter_code_project();
-- Updating only the derived field invokes the same meter used for future writes.
UPDATE "CodeProject" SET "retainedPayloadBytes" = 0;
ALTER TABLE "CodeProjectRevision"
  ADD COLUMN "retainedPayloadBytes" BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT "CodeProjectRevision_retained_payload_bytes_nonnegative"
    CHECK ("retainedPayloadBytes" >= 0);
CREATE FUNCTION zoebuild_meter_code_project_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."retainedPayloadBytes" := octet_length(convert_to(NEW."snapshot"::text, 'UTF8'))::bigint;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CodeProjectRevision_retained_payload_meter"
  BEFORE INSERT OR UPDATE OF "snapshot", "retainedPayloadBytes" ON "CodeProjectRevision"
  FOR EACH ROW EXECUTE FUNCTION zoebuild_meter_code_project_revision();
-- Updating only the derived field invokes the same meter used for future writes.
UPDATE "CodeProjectRevision" SET "retainedPayloadBytes" = 0;
ALTER TABLE "ZoeBuildAgentCheckpoint"
  ADD COLUMN "retainedPayloadBytes" BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT "ZoeBuildAgentCheckpoint_retained_payload_bytes_nonnegative"
    CHECK ("retainedPayloadBytes" >= 0);
CREATE FUNCTION zoebuild_meter_zoe_build_agent_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."retainedPayloadBytes" := octet_length(convert_to(NEW."ciphertext", 'UTF8'))::bigint;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "ZoeBuildAgentCheckpoint_retained_payload_meter"
  BEFORE INSERT OR UPDATE OF "ciphertext", "retainedPayloadBytes" ON "ZoeBuildAgentCheckpoint"
  FOR EACH ROW EXECUTE FUNCTION zoebuild_meter_zoe_build_agent_checkpoint();
-- Updating only the derived field invokes the same meter used for future writes.
UPDATE "ZoeBuildAgentCheckpoint" SET "retainedPayloadBytes" = 0;
ALTER TABLE "BuildManagedBinaryRevision"
  ADD COLUMN "retainedPayloadBytes" BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT "BuildManagedBinaryRevision_retained_payload_bytes_nonnegative"
    CHECK ("retainedPayloadBytes" >= 0);
CREATE FUNCTION zoebuild_meter_build_managed_binary_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."retainedPayloadBytes" := octet_length(convert_to(NEW."manifest"::text, 'UTF8'))::bigint;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildManagedBinaryRevision_retained_payload_meter"
  BEFORE INSERT OR UPDATE OF "manifest", "retainedPayloadBytes" ON "BuildManagedBinaryRevision"
  FOR EACH ROW EXECUTE FUNCTION zoebuild_meter_build_managed_binary_revision();
-- Updating only the derived field invokes the same meter used for future writes.
UPDATE "BuildManagedBinaryRevision" SET "retainedPayloadBytes" = 0;
ALTER TABLE "BuildArtifactFile"
  ADD COLUMN "retainedPayloadBytes" BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT "BuildArtifactFile_retained_payload_bytes_nonnegative"
    CHECK ("retainedPayloadBytes" >= 0);
CREATE FUNCTION zoebuild_meter_build_artifact_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."retainedPayloadBytes" := octet_length(NEW."content")::bigint;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildArtifactFile_retained_payload_meter"
  BEFORE INSERT OR UPDATE OF "content", "retainedPayloadBytes" ON "BuildArtifactFile"
  FOR EACH ROW EXECUTE FUNCTION zoebuild_meter_build_artifact_file();
-- Updating only the derived field invokes the same meter used for future writes.
UPDATE "BuildArtifactFile" SET "retainedPayloadBytes" = 0;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CodeProject" WHERE "retainedPayloadBytes" IS DISTINCT FROM octet_length(convert_to("workspace"::text, 'UTF8'))::bigint) THEN
    RAISE EXCEPTION 'Retained storage backfill mismatch: CodeProject';
  END IF;
  IF EXISTS (SELECT 1 FROM "CodeProjectRevision" WHERE "retainedPayloadBytes" IS DISTINCT FROM octet_length(convert_to("snapshot"::text, 'UTF8'))::bigint) THEN
    RAISE EXCEPTION 'Retained storage backfill mismatch: CodeProjectRevision';
  END IF;
  IF EXISTS (SELECT 1 FROM "ZoeBuildAgentCheckpoint" WHERE "retainedPayloadBytes" IS DISTINCT FROM octet_length(convert_to("ciphertext", 'UTF8'))::bigint) THEN
    RAISE EXCEPTION 'Retained storage backfill mismatch: ZoeBuildAgentCheckpoint';
  END IF;
  IF EXISTS (SELECT 1 FROM "BuildManagedBinaryRevision" WHERE "retainedPayloadBytes" IS DISTINCT FROM octet_length(convert_to("manifest"::text, 'UTF8'))::bigint) THEN
    RAISE EXCEPTION 'Retained storage backfill mismatch: BuildManagedBinaryRevision';
  END IF;
  IF EXISTS (SELECT 1 FROM "BuildArtifactFile" WHERE "retainedPayloadBytes" IS DISTINCT FROM octet_length("content")::bigint) THEN
    RAISE EXCEPTION 'Retained storage backfill mismatch: BuildArtifactFile';
  END IF;
END;
$$;
COMMIT;
