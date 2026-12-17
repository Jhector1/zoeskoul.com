CREATE TABLE "PlatformBuilderCatalogRevision" (
    "id" VARCHAR(64) NOT NULL,
    "plans" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlatformBuilderCatalogRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PlatformBuilderCatalogRevision_digest_check" CHECK ("id" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "PlatformBuilderCatalogRevision_plans_check" CHECK (jsonb_typeof("plans") = 'array' AND jsonb_array_length("plans") = 3)
);
CREATE INDEX "PlatformBuilderCatalogRevision_createdAt_idx" ON "PlatformBuilderCatalogRevision"("createdAt");
