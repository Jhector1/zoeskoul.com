\set ON_ERROR_STOP on
-- Run only on a disposable local/rehearsal database. The migration commits.
CREATE SCHEMA supersession_rehearsal;
SET search_path TO supersession_rehearsal;
CREATE TABLE "BuildProject" (id TEXT PRIMARY KEY);
CREATE TABLE "BuildDeployment" (id TEXT PRIMARY KEY,"buildProjectId" TEXT NOT NULL REFERENCES "BuildProject"(id) ON DELETE CASCADE);
\ir ../migrations/20261125180000_zoebuild_hosted_activation_selection/migration.sql
\ir ../migrations/20261125190000_zoebuild_hosted_publication_operation/migration.sql
INSERT INTO "BuildProject" VALUES ('project-one');
INSERT INTO "BuildDeployment" VALUES ('release-one','project-one'),('release-two','project-one');
INSERT INTO "BuildHostedPublicationOperation" (id,"buildProjectId","requestedByOwnerId","expectedGeneration",action,"targetDeploymentId","targetSourceVersion","targetArtifactHash","targetObjectSha256") VALUES ('operation-one','project-one','owner-one',0,'publish','release-one',1,repeat('a',64),repeat('b',64));
\ir ../migrations/20261215020000_zoebuild_publication_supersession/migration.sql
BEGIN;
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "BuildHostedPublicationOperation" WHERE id='operation-one' AND "supersededBy" IS NULL AND "completedAt" IS NULL) THEN RAISE EXCEPTION 'predecessor lost'; END IF;
 BEGIN
  INSERT INTO "BuildHostedPublicationOperation" (id,"buildProjectId","requestedByOwnerId","expectedGeneration",action) VALUES ('other-operation','project-one','owner-one',1,'unpublish');
  RAISE EXCEPTION 'second pending accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  UPDATE "BuildHostedPublicationOperation" SET "supersededAt"=CURRENT_TIMESTAMP,"supersededBy"='missing-operation' WHERE id='operation-one';
  SET CONSTRAINTS ALL IMMEDIATE;
  RAISE EXCEPTION 'missing successor accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 UPDATE "BuildHostedPublicationOperation" SET "supersededAt"=CURRENT_TIMESTAMP,"supersededBy"='operation-two' WHERE id='operation-one';
 INSERT INTO "BuildHostedPublicationOperation" (id,"buildProjectId","requestedByOwnerId","expectedGeneration",action,"targetDeploymentId","targetSourceVersion","targetArtifactHash","targetObjectSha256") VALUES ('operation-two','project-one','owner-one',0,'publish','release-two',2,repeat('c',64),repeat('d',64));
 SET CONSTRAINTS ALL IMMEDIATE;
 BEGIN
  UPDATE "BuildHostedPublicationOperation" SET "completedAt"=CURRENT_TIMESTAMP,"activationToken"='2026-12-15T06:00:00Z' WHERE id='operation-one';
  RAISE EXCEPTION 'superseded completion accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 IF (SELECT count(*) FROM "BuildHostedPublicationOperation" WHERE "completedAt" IS NULL AND "supersededBy" IS NULL)<>1 THEN RAISE EXCEPTION 'invalid current pending count'; END IF;
 IF (SELECT count(*) FROM "BuildHostedPublicationOperation")<>2 THEN RAISE EXCEPTION 'history lost'; END IF;
 RAISE NOTICE 'PUBLICATION_SUPERSESSION_CONSTRAINTS=PASS';
END $$;
ROLLBACK;
DROP SCHEMA supersession_rehearsal CASCADE;
