\set ON_ERROR_STOP on
-- Disposable fixture only. All DDL and rows are rolled back.
BEGIN;
CREATE SCHEMA hosted_bundle_identity_rehearsal;
SET LOCAL search_path TO hosted_bundle_identity_rehearsal;
CREATE TABLE "BuildArtifact" (
  id text PRIMARY KEY, "buildProjectId" text NOT NULL, "sourceVersion" integer NOT NULL,
  "artifactHash" varchar(64) NOT NULL, "outputPath" text NOT NULL
);
CREATE UNIQUE INDEX "BuildArtifact_buildProjectId_sourceVersion_artifactHash_key"
  ON "BuildArtifact" ("buildProjectId", "sourceVersion", "artifactHash");
CREATE TABLE "BuildDeployment" (id text PRIMARY KEY, "buildArtifactId" text REFERENCES "BuildArtifact"(id));
INSERT INTO "BuildArtifact" VALUES ('active-artifact','project-one',1,repeat('a',64),'published-artifacts/owner-one/project-one/1/'||repeat('a',64)||'/'||repeat('b',64)),
  ('legacy-artifact','project-two',1,repeat('a',64),'dist');
INSERT INTO "BuildDeployment" VALUES ('active-deployment','active-artifact');
\ir ../migrations/20261223233000_zoebuild_hosted_bundle_identity/migration.sql
DO $$
BEGIN
  INSERT INTO "BuildArtifact" VALUES ('candidate-artifact','project-one',1,repeat('a',64),'published-artifacts/owner-one/project-one/1/'||repeat('a',64)||'/'||repeat('c',64));
  INSERT INTO "BuildDeployment" VALUES ('candidate-deployment','candidate-artifact');
  BEGIN
    INSERT INTO "BuildArtifact" SELECT 'duplicate',"buildProjectId","sourceVersion","artifactHash","outputPath" FROM "BuildArtifact" WHERE id='candidate-artifact';
    RAISE EXCEPTION 'duplicate immutable bundle accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    INSERT INTO "BuildArtifact" VALUES ('legacy-duplicate','project-two',1,repeat('a',64),'dist');
    RAISE EXCEPTION 'legacy duplicate accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF NOT EXISTS(SELECT 1 FROM "BuildDeployment" d JOIN "BuildArtifact" a ON a.id=d."buildArtifactId" WHERE d.id='active-deployment' AND a.id='active-artifact' AND right(a."outputPath",64)=repeat('b',64)) THEN
    RAISE EXCEPTION 'active deployment identity changed';
  END IF;
  IF (SELECT count(*) FROM "BuildArtifact" WHERE "buildProjectId"='project-one' AND "sourceVersion"=1 AND "artifactHash"=repeat('a',64))<>2 THEN RAISE EXCEPTION 'distinct bundles not retained'; END IF;
  RAISE NOTICE 'HOSTED_BUNDLE_IDENTITY_FIXTURE=PASS';
END $$;
ROLLBACK;
