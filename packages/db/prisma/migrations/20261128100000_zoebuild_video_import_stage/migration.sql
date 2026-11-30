-- Additive stage metadata, preserving all existing jobs and quotas.
ALTER TABLE "BuildMediaGenerationJob" ADD COLUMN "videoImportStage" VARCHAR(24),
  ADD COLUMN "videoImportAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "BuildMediaGenerationJob" ADD CONSTRAINT "BuildMediaGenerationJob_import_stage_check" CHECK (
  "videoImportAttempts" BETWEEN 0 AND 3 AND ("kind" = 'video' OR "videoImportAttempts" = 0)
  AND ("videoImportStage" IS NULL OR ("kind" = 'video' AND "state" IN ('pending','uncertain')
    AND "providerJobId" IS NOT NULL AND "videoImportAttempts" > 0 AND "videoImportStage" IN ('downloading','validating','saving','download_retry','save_retry','validation_blocked')))
);
