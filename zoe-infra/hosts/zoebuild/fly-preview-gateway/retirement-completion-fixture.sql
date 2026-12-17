-- Run with psql -X -v ON_ERROR_STOP=1 in a fresh disposable database only.
\ir retirement-guard-fixture.sql
ALTER TABLE "BuildResource" ADD COLUMN region text;
\ir ../../../../packages/db/prisma/migrations/20261213030000_zoebuild_fly_retirement_completion/migration.sql
DO $$ BEGIN
  BEGIN UPDATE "BuildResource" SET status='deleted',"secretRef"=NULL WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE' THEN RAISE; END IF; END;
END $$;
UPDATE "BuildResource" SET status='deleting',config=config || '{"retirementOperationId":"22222222-2222-4222-8222-222222222222","retirementPhase":"requested"}' WHERE id='fly-a';
DO $$ BEGIN
  BEGIN DELETE FROM "BuildSecret" WHERE "buildProjectId"='project-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED' THEN RAISE; END IF; END;
  BEGIN UPDATE "BuildResource" SET status='deleted',"secretRef"=NULL WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED' THEN RAISE; END IF; END;
  BEGIN UPDATE "BuildResource" SET config=config || '{"retirementPhase":"remote-absent","retirementAbsentSince":1000,"retirementObservedAt":31000}' WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED' THEN RAISE; END IF; END;
END $$;
UPDATE "BuildResource" SET config=config || '{"retirementPhase":"delete-sent","retirementAttemptedAt":500,"retirementAbsentSince":1000}' WHERE id='fly-a';
DO $$ BEGIN
  BEGIN UPDATE "BuildResource" SET config=config || '{"retirementPhase":"remote-absent","retirementObservedAt":30999}' WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_RESOURCE_JOURNAL_INVALID' THEN RAISE; END IF; END;
END $$;
UPDATE "BuildResource" SET config=config || '{"retirementPhase":"remote-absent","retirementObservedAt":31000}' WHERE id='fly-a';
BEGIN;
UPDATE "BuildResource" SET status='deleted',"secretRef"=NULL WHERE id='fly-a';
DELETE FROM "BuildSecret" WHERE "buildProjectId"='project-a';
ROLLBACK;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "BuildSecret" WHERE "buildProjectId"='project-a') OR NOT EXISTS (SELECT 1 FROM "BuildResource" WHERE id='fly-a' AND status='deleting') THEN RAISE EXCEPTION 'ROLLBACK_INTEGRITY_FAILED'; END IF;
END $$;
BEGIN;
UPDATE "BuildResource" SET status='deleted',"secretRef"=NULL WHERE id='fly-a';
DELETE FROM "BuildSecret" WHERE "buildProjectId"='project-a';
COMMIT;
DO $$ BEGIN
  BEGIN UPDATE "BuildResource" SET status='ready' WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE' THEN RAISE; END IF; END;
END $$;
DELETE FROM "BuildProject" WHERE id='project-a';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "BuildResource" WHERE id='fly-a') OR EXISTS (SELECT 1 FROM "BuildSecret" WHERE "buildProjectId"='project-a') THEN RAISE EXCEPTION 'RETIREMENT_CASCADE_FAILED'; END IF;
END $$;
SELECT 'FLY_RETIREMENT_COMPLETION_DB_GUARD=PASS';
