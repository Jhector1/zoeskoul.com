CREATE TABLE "BuildDevelopmentPreviewAdmissionChallenge" (
  "id" varchar(64) PRIMARY KEY,
  "userId" varchar(128) NOT NULL,
  "buildProjectId" text NOT NULL,
  "previewId" varchar(128) NOT NULL,
  "sourceVersion" integer NOT NULL,
  "applicationHost" varchar(253) NOT NULL,
  "editorOrigin" varchar(300) NOT NULL,
  "requestedPath" varchar(4096) NOT NULL,
  "expiresAt" timestamptz(3) NOT NULL,
  "consumedAt" timestamptz(3),
  "revokedAt" timestamptz(3),
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BuildDevelopmentPreviewAdmissionChallenge_buildProjectId_fkey"
    FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE CASCADE,
  CONSTRAINT "zoebuild_preview_admission_revision_check" CHECK ("sourceVersion" >= 1),
  CONSTRAINT "zoebuild_preview_admission_consumption_check" CHECK ("consumedAt" IS NULL OR "consumedAt" >= "createdAt")
);

CREATE INDEX "zoebuild_preview_admission_scope_idx"
  ON "BuildDevelopmentPreviewAdmissionChallenge" ("buildProjectId", "previewId", "userId", "revokedAt");
CREATE INDEX "zoebuild_preview_admission_expiry_idx"
  ON "BuildDevelopmentPreviewAdmissionChallenge" ("expiresAt");
