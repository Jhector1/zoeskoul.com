-- Additive platform resource type. No application database DDL or data rewrite.
ALTER TYPE "BuildResourceType" ADD VALUE 'preview_origin';
CREATE UNIQUE INDEX "BuildResource_fly_preview_project_key" ON "BuildResource"("buildProjectId") WHERE provider='zoebuild-fly-preview-v1';
CREATE UNIQUE INDEX "BuildResource_fly_preview_remote_key" ON "BuildResource"("providerRef") WHERE provider='zoebuild-fly-preview-v1' AND "providerRef" IS NOT NULL;
