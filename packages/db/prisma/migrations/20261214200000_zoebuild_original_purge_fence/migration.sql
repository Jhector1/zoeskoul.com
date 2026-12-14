-- Explicit completed multipart reclamation. Durable receipt survives object/catalog deletion.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "BuildMediaOriginalPurge" (
  "assetId" VARCHAR(128) PRIMARY KEY,
  "buildProjectId" TEXT NOT NULL REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ownerId" VARCHAR(128) NOT NULL,
  "objectKey" VARCHAR(512) NOT NULL,
  "sha256" VARCHAR(64) NOT NULL,
  "byteLength" BIGINT NOT NULL CHECK ("byteLength">0),
  "writeId" VARCHAR(32) NOT NULL,
  "uploadId" VARCHAR(2048) NOT NULL,
  "trashedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CHECK ("assetId" ~ '^asset_[0-9a-f]{32}$' AND "sha256" ~ '^[0-9a-f]{64}$' AND "writeId" ~ '^[0-9a-f]{32}$'),
  CHECK ("objectKey"=('project-media/'||"ownerId"||'/'||"buildProjectId"||'/'||"assetId"||'/'||"sha256"))
);
CREATE INDEX "BuildMediaOriginalPurge_project_completed_idx" ON "BuildMediaOriginalPurge"("buildProjectId","completedAt");
CREATE INDEX "BuildMediaOriginalPurge_pending_idx" ON "BuildMediaOriginalPurge"("updatedAt","assetId") WHERE "completedAt" IS NULL;

-- Claim/finalization take FOR UPDATE on the same project and change its row.
-- Reference writers take FOR SHARE, so a stale RepeatableRead/Serializable
-- snapshot cannot cross the committed fence. Pending purge blocks reference-
-- bearing writes, not reads, uploads, folder operations or unrelated projects.
-- Existing opaque records are checked conservatively before claim.
CREATE FUNCTION zoebuild_original_purge_reference_fence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE project_id text; owner_id text; payload text;
BEGIN
  IF TG_TABLE_NAME='CodeProject' THEN
    SELECT b.id INTO project_id FROM "BuildProject" b WHERE b."codeProjectId"=NEW.id;
  ELSIF TG_TABLE_NAME='CodeProjectRevision' THEN
    SELECT b.id INTO project_id FROM "BuildProject" b WHERE b."codeProjectId"=NEW."projectId";
  ELSIF TG_TABLE_NAME='BuildArtifactFile' THEN
    SELECT a."buildProjectId" INTO project_id FROM "BuildArtifact" a WHERE a.id=NEW."artifactId";
  ELSIF TG_TABLE_NAME='BuildProject' THEN
    project_id=NEW.id;
  ELSIF TG_TABLE_NAME='ZoeBuildCandidateCommerceGrant' THEN
    project_id=NEW."projectId";
  ELSE
    project_id=NEW."buildProjectId";
  END IF;
  IF project_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='BuildProject' THEN
    SELECT c."ownerId" INTO owner_id FROM "CodeProject" c WHERE c.id=NEW."codeProjectId";
  ELSE
    SELECT c."ownerId" INTO owner_id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=project_id FOR SHARE OF b;
  END IF;
  IF EXISTS(SELECT 1 FROM "BuildMediaOriginalPurge" p WHERE p."buildProjectId"=project_id AND p."completedAt" IS NULL) THEN
    RAISE EXCEPTION 'BUILD_PROJECT_MEDIA_PURGE_PENDING' USING ERRCODE='55000';
  END IF;
  -- Reject stale explicit IDs after deletion as well. Compiled files derive
  -- from guarded source; they are bytea, not serialized into a huge JSON value.
  IF TG_TABLE_NAME='BuildArtifactFile' THEN
    IF EXISTS(SELECT 1 FROM "BuildMediaOriginalPurge" p WHERE p."buildProjectId"=project_id AND position(convert_to(p."assetId",'UTF8') in NEW.content)>0) THEN
      RAISE EXCEPTION 'BUILD_PROJECT_MEDIA_PURGED_REFERENCE' USING ERRCODE='55000';
    END IF;
    RETURN NEW;
  END IF;
  IF EXISTS(SELECT 1 FROM "BuildMediaOriginalPurge" p WHERE p."buildProjectId"=project_id) THEN
    payload=to_jsonb(NEW)::text;
    IF EXISTS(SELECT 1 FROM "BuildMediaOriginalPurge" p WHERE p."buildProjectId"=project_id AND p."ownerId"=owner_id AND strpos(payload,p."assetId")>0) THEN
      RAISE EXCEPTION 'BUILD_PROJECT_MEDIA_PURGED_REFERENCE' USING ERRCODE='55000';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER zoebuild_media_purge_code_head BEFORE UPDATE OF workspace,settings,meta,"currentVersion",description ON "CodeProject" FOR EACH ROW EXECUTE FUNCTION zoebuild_original_purge_reference_fence();
CREATE TRIGGER zoebuild_media_purge_spec BEFORE UPDATE OF specification ON "BuildProject" FOR EACH ROW EXECUTE FUNCTION zoebuild_original_purge_reference_fence();
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['CodeProjectRevision','BuildManagedBinaryRevision','ZoeBuildChatMessage','ZoeBuildChatLineage','ZoeBuildAgentCheckpoint','BuildRun','BuildArtifact','BuildArtifactFile','BuildDeployment','BuildHostedPublicationOperation','BuildResource','BuildShopifyMutationReceipt','BuildManagedBinaryUploadIntent','BuildMediaVariant','BuildMediaOptimizationAttempt','BuildMediaGenerationJob','ZoeBuildCandidateCommerceGrant'] LOOP
    EXECUTE format('CREATE TRIGGER zoebuild_media_purge_reference BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION zoebuild_original_purge_reference_fence()',t);
  END LOOP;
END $$;
COMMIT;
