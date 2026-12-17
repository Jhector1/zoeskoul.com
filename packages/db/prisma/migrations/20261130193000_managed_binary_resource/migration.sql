BEGIN;
ALTER TYPE "PlatformResourceKey" ADD VALUE 'build_managed_binary_bytes';

-- A project cannot disappear between journal creation and its private R2 PUT.
ALTER TABLE "BuildManagedBinaryUploadIntent"
  DROP CONSTRAINT "BuildManagedBinaryUploadIntent_buildProjectId_fkey",
  ADD CONSTRAINT "BuildManagedBinaryUploadIntent_buildProjectId_fkey"
    FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
COMMIT;
