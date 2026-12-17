-- Durable cancellation and deterministic validation rejection for pending originals.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "BuildMediaMultipartUpload" DROP CONSTRAINT "BuildMediaMultipartUpload_phase_check";
ALTER TABLE "BuildMediaMultipartUpload" ADD CONSTRAINT "BuildMediaMultipartUpload_phase_check" CHECK (
  ("phase" IN ('admitted','starting') AND "uploadId" IS NULL) OR
  ("phase" IN ('uploading','completing','verified','ready','canceling','rejected') AND "uploadId" IS NOT NULL));
COMMIT;
