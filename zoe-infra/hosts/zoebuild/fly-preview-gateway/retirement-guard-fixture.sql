-- Run ONLY in a fresh disposable database. Minimal journal shape, not production schema.
CREATE TYPE "BuildResourceType" AS ENUM ('preview_origin','database');
CREATE TYPE "BuildResourceStatus" AS ENUM ('provisioning','ready','deleting','deleted');
CREATE TABLE "BuildProject" (id text PRIMARY KEY);
CREATE TABLE "BuildSecret" (id text PRIMARY KEY,"buildProjectId" text NOT NULL REFERENCES "BuildProject" ON DELETE CASCADE);
CREATE TABLE "BuildResource" (id text PRIMARY KEY,"buildProjectId" text NOT NULL REFERENCES "BuildProject" ON DELETE CASCADE,type "BuildResourceType" NOT NULL,provider text NOT NULL,"providerRef" text,status "BuildResourceStatus" NOT NULL,"secretRef" text,config jsonb);
\ir ../../../../packages/db/prisma/migrations/20261212231000_zoebuild_fly_origin_retirement_guard/migration.sql
INSERT INTO "BuildProject" VALUES ('project-a'),('project-b');
INSERT INTO "BuildSecret" VALUES ('11111111-1111-4111-8111-111111111111','project-a');
INSERT INTO "BuildResource" VALUES ('fly-a','project-a','preview_origin','zoebuild-fly-preview-v1',NULL,'provisioning','zoebuild-secret:v1:11111111-1111-4111-8111-111111111111','{"schemaVersion":1,"hostname":"p-mf-0123456789.fly.dev","operationId":"11111111-1111-4111-8111-111111111111","organizationId":123,"organizationSlug":"personal","phase":"app"}');
UPDATE "BuildResource" SET config=config || '{"appReceiptId":"app-opaque","phase":"app-created"}' WHERE id='fly-a';
UPDATE "BuildResource" SET "providerRef"='app-opaque', config=config || '{"appNumericId":456,"phase":"ip"}' WHERE id='fly-a';
UPDATE "BuildResource" SET status='ready',config=config || '{"phase":"proof","machineId":"machine1"}' WHERE id='fly-a';
DO $$ BEGIN
  BEGIN DELETE FROM "BuildResource" WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED' THEN RAISE; END IF; END;
  BEGIN DELETE FROM "BuildSecret" WHERE "buildProjectId"='project-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED' THEN RAISE; END IF; END;
  BEGIN DELETE FROM "BuildProject" WHERE id='project-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED' THEN RAISE; END IF; END;
  BEGIN UPDATE "BuildResource" SET status='deleted' WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE' THEN RAISE; END IF; END;
  BEGIN UPDATE "BuildResource" SET config=config || '{"appReceiptId":"wrong-opaque"}' WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE' THEN RAISE; END IF; END;
  BEGIN UPDATE "BuildResource" SET config=config || '{"appNumericId":999}' WHERE id='fly-a'; RAISE EXCEPTION 'EXPECTED_GUARD_MISSING'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE' THEN RAISE; END IF; END;
END $$;
INSERT INTO "BuildResource" VALUES ('other','project-b','database','other-provider',NULL,'ready',NULL,NULL);
DELETE FROM "BuildProject" WHERE id='project-b';
SELECT 'FLY_RETIREMENT_DB_GUARD=PASS' AS result;
