-- Transport evidence only. Original objects remain bound to the private media catalog.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "BuildMediaMultipartUpload" (
  "assetId" VARCHAR(128) NOT NULL PRIMARY KEY,
  "writeId" VARCHAR(32) NOT NULL UNIQUE,
  "phase" VARCHAR(16) NOT NULL,
  "uploadId" VARCHAR(2048),
  "requestName" VARCHAR(240) NOT NULL,
  "requestFolderId" VARCHAR(128),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BuildMediaMultipartUpload_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "BuildMediaAsset"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BuildMediaMultipartUpload_phase_check" CHECK (
    ("phase" IN ('admitted','starting') AND "uploadId" IS NULL) OR
    ("phase" IN ('uploading','completing','verified','ready') AND "uploadId" IS NOT NULL)),
  CONSTRAINT "BuildMediaMultipartUpload_write_check" CHECK ("writeId" ~ '^[a-f0-9]{32}$')
);
CREATE INDEX "BuildMediaMultipartUpload_phase_updatedAt_idx" ON "BuildMediaMultipartUpload"("phase","updatedAt");
CREATE TABLE "BuildMediaMultipartPart" (
  "assetId" VARCHAR(128) NOT NULL,
  "partNumber" INTEGER NOT NULL,
  "byteLength" INTEGER NOT NULL,
  "sha256" VARCHAR(64) NOT NULL,
  "etag" VARCHAR(34),
  CONSTRAINT "BuildMediaMultipartPart_pkey" PRIMARY KEY ("assetId","partNumber"),
  CONSTRAINT "BuildMediaMultipartPart_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "BuildMediaMultipartUpload"("assetId") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "BuildMediaMultipartPart_number_check" CHECK ("partNumber" BETWEEN 1 AND 10000 AND "byteLength" > 0),
  CONSTRAINT "BuildMediaMultipartPart_digest_check" CHECK ("sha256" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "BuildMediaMultipartPart_etag_check" CHECK ("etag" IS NULL OR "etag" ~ '^"[0-9a-f]{32}"$')
);
COMMIT;
