-- Retain immutable optimized objects referenced by existing managed source revisions.
CREATE UNIQUE INDEX "BuildMediaVariant_managed_pin_key" ON "BuildMediaVariant"("identity", "ownerId", "buildProjectId", "sha256");
CREATE UNIQUE INDEX "BuildManagedBinaryRevision_pin_scope_key" ON "BuildManagedBinaryRevision"("buildProjectId", "sourceVersion", "ownerId");
CREATE TABLE "BuildManagedBinaryVariantPin" (
  "buildProjectId" TEXT NOT NULL,
  "sourceVersion" INTEGER NOT NULL,
  "ownerId" VARCHAR(128) NOT NULL,
  "variantIdentity" VARCHAR(576) NOT NULL,
  "variantSha256" VARCHAR(64) NOT NULL,
  CONSTRAINT "BuildManagedBinaryVariantPin_pkey" PRIMARY KEY ("buildProjectId", "sourceVersion", "variantIdentity"),
  CONSTRAINT "BuildManagedBinaryVariantPin_revision_fkey" FOREIGN KEY ("buildProjectId", "sourceVersion", "ownerId") REFERENCES "BuildManagedBinaryRevision"("buildProjectId", "sourceVersion", "ownerId") ON DELETE CASCADE ON UPDATE RESTRICT,
  -- Defer deletion checking to allow whole-project cascades, but not independent
  -- deletion of a catalog object while any saved revision still pins it.
  CONSTRAINT "BuildManagedBinaryVariantPin_variant_fkey" FOREIGN KEY ("variantIdentity", "ownerId", "buildProjectId", "variantSha256") REFERENCES "BuildMediaVariant"("identity", "ownerId", "buildProjectId", "sha256") ON DELETE NO ACTION ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "BuildManagedBinaryVariantPin_variant_idx" ON "BuildManagedBinaryVariantPin"("variantIdentity", "ownerId", "buildProjectId", "variantSha256");
