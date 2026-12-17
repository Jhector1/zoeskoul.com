-- Original media storage is quota-driven; generated variants retain their existing bounds.
-- Run only in the coordinated deployment migration gate. This type change rewrites
-- the table and requires an exclusive lock; do not run on a live service ad hoc.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "BuildMediaAsset" ALTER COLUMN "byteLength" TYPE BIGINT USING "byteLength"::bigint;
COMMIT;
