-- Align the durable managed-binary upload journal with the canonical
-- ZoeBuild resource policy (ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes).
-- The previous 20 MiB database ceiling rejected valid 20–64 MiB uploads
-- after application validation and quota reservation.
ALTER TABLE "BuildManagedBinaryUploadIntent"
  DROP CONSTRAINT "BuildManagedBinaryUploadIntent_byteLength_check",
  ADD CONSTRAINT "BuildManagedBinaryUploadIntent_byteLength_check"
    CHECK ("byteLength" > 0 AND "byteLength" <= 67108864);
