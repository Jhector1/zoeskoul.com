BEGIN;
-- A private uncommitted head has base 0; saved revisions/manifests and public
-- native preview admission remain strictly positive. Existing rows unchanged.
ALTER TABLE "ZoeBuildAgentCheckpoint" DROP CONSTRAINT "ZoeBuildAgentCheckpoint_sourceVersion_check";
ALTER TABLE "ZoeBuildAgentCheckpoint" ADD CONSTRAINT "ZoeBuildAgentCheckpoint_sourceVersion_check" CHECK ("sourceVersion" >= 0);
ALTER TABLE "BuildManagedBinaryUploadIntent" DROP CONSTRAINT "BuildManagedBinaryUploadIntent_plannedBaseVersion_check";
ALTER TABLE "BuildManagedBinaryUploadIntent" ADD CONSTRAINT "BuildManagedBinaryUploadIntent_plannedBaseVersion_check" CHECK ("plannedBaseVersion" >= 0);
COMMIT;
