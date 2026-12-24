-- A compiled artifact hash identifies output files, not the complete hosted
-- bundle (which also binds the snapshot and runtime dependency receipt).
-- Keep all existing rows, IDs, object paths and deployment foreign keys intact.
-- One atomic statement installs the replacement uniqueness rule before dropping
-- the old one. The existing static publisher continues to use outputPath=dist.
DO $$
BEGIN
  CREATE UNIQUE INDEX "BuildArtifact_bundle_identity_key"
    ON "BuildArtifact" ("buildProjectId", "sourceVersion", "artifactHash", "outputPath");
  DROP INDEX "BuildArtifact_buildProjectId_sourceVersion_artifactHash_key";
END $$;
